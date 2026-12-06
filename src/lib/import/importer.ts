/**
 * Import orchestration shared by the CLI and the web API route. TV only:
 * parse.ts has already left the export's movies out (moviesSkipped).
 *
 *   computePlan  — reads existing records for idempotency and diffs the export
 *                  against them (create/update/skip counts). Pure read side.
 *   executeImport — the three write phases (listItems, watch diary via batched
 *                  applyWrites, watchlist), driven off the plan.
 *
 * Idempotency is a property of the diff, not of any persisted job state: both
 * functions re-read the account's records every run, so a re-upload after a
 * crash (or a completed import) skips everything already written. Progress and
 * log are surfaced through callbacks — the CLI prints them, the web route folds
 * them into the in-memory job.
 */
import type { Agent } from "@atproto/api";
import type {
  Logger,
  MoviesSkipped,
  ParsedExport,
  PlayEvent,
  WatchlistEntry,
  WatchedEpisode,
} from "./parse.ts";
import { watchlistGroup, workKey } from "./parse.ts";
import { isTvMediaType } from "../mediaType.ts";
import {
  getCachedDetail,
  getTmdbCallCount,
  prefetchDetails,
} from "./tmdb.ts";
import {
  PUBLIC_REPO,
  createRecord as writeCreate,
  putRecord as writePut,
  applyWritesCreate,
  type BatchCreate,
  type WriteDestination,
} from "../atproto/write.ts";
import {
  LIST_ITEM_COLLECTION,
  LIST_COLLECTION,
  WATCH_COLLECTION,
  WRITE_BATCH,
  buildListItemValue,
  buildWatchValue,
  ensureList,
  indexExistingItems,
  listAllRecords,
  mergeEpisodes,
  planWatchValue,
  targetListType,
  watchKeys,
  withRateLimit,
  type ListType,
  type RepoRecord,
  type StrongRef,
} from "./records.ts";
import {
  POINTS,
  now as budgetNow,
  waitForBulkBudget,
  type WaitReason,
} from "../atproto/writeBudget.ts";

export interface ImportCounts {
  events: number;
  // Distinct shows played.
  shows: number;
  // What the plan left out of the export (movies are never imported).
  moviesSkipped: MoviesSkipped;
  listItemsToCreate: number;
  listItemsToUpdate: number;
  watchesToWrite: number;
  watchesSkipped: number;
  watchlistParsed: number;
  watchlistToCreate: number;
  watchlistSkipped: number;
  tmdbCallsNeeded: number;
}

export interface ImportPlan {
  parsed: ParsedExport;
  itemByTmdb: Map<string, RepoRecord>;
  existingWatchKeys: Set<string>;
  existingLists: RepoRecord[];
  watchlistToCreate: WatchlistEntry[];
  counts: ImportCounts;
  // Where the diary (at.stim.tv.log) records live: read for
  // idempotency here and written to by executeImport. The Popfeed shelf
  // (lists/listItems) always stays on the public repo.
  diary: WriteDestination;
}

export interface ComputePlanOptions {
  prefetch?: boolean;
  log?: Logger;
  // Diary destination from resolveRouting (the diary space for spaces
  // accounts). Defaults to the public repo.
  diary?: WriteDestination;
}

const noop: Logger = () => {};

// Each event's idempotency key, in event order (undated plays numbered by
// occurrence: watchKeys).
function eventWatchKeys(events: PlayEvent[], rewatchFlags: boolean[]): string[] {
  return watchKeys(events.map((ev, i) => planWatchValue(ev, rewatchFlags[i])));
}

export async function computePlan(
  agent: Agent | null,
  did: string,
  parsed: ParsedExport,
  opts: ComputePlanOptions = {},
): Promise<ImportPlan> {
  const log = opts.log ?? noop;
  const diary = opts.diary ?? PUBLIC_REPO;
  const { events, works, rewatchFlags, watchlistEntries } = parsed;

  let existingItems: RepoRecord[] = [];
  let existingLists: RepoRecord[] = [];
  const existingWatchKeys = new Set<string>();
  if (agent) {
    log("Reading existing records for idempotency...");
    existingItems = await listAllRecords(agent, did, LIST_ITEM_COLLECTION);
    existingLists = await listAllRecords(agent, did, LIST_COLLECTION);
    const watches = await listAllRecords(agent, did, WATCH_COLLECTION, diary);
    // Only TV logs are plays this import could have written; a movie log an
    // earlier import left is never mistaken for one (src/lib/mediaType.ts).
    const tvValues = watches.map((w) => w.value).filter((v) => isTvMediaType(v.mediaType));
    for (const k of watchKeys(tvValues)) existingWatchKeys.add(k);
    log(
      `  existing: ${existingItems.length} listItems, ${watches.length} watch records`,
    );
  }

  const itemByTmdb = indexExistingItems(existingItems);

  const tmdbNeeded = works.filter(
    (w) => getCachedDetail(w.tmdbId) === null,
  ).length;
  if (agent && opts.prefetch) {
    log(`Fetching TMDB details for ${works.length} works...`);
    await prefetchDetails(works, {
      log,
      onError: (m) => log(`  ! ${m}`),
    });
  }

  let watchesToWrite = 0;
  for (const k of eventWatchKeys(events, rewatchFlags)) {
    if (!existingWatchKeys.has(k)) watchesToWrite++;
  }

  let listItemsToCreate = 0;
  let listItemsToUpdate = 0;
  for (const g of works) {
    const existing = itemByTmdb.get(g.key);
    if (!existing) {
      listItemsToCreate++;
    } else {
      const prevEps =
        (existing.value.watchedEpisodes as WatchedEpisode[] | undefined) ?? [];
      const prevKeys = new Set(
        prevEps.map((e) => `${e.seasonNumber}-${e.episodeNumber}`),
      );
      const hasNew = [...g.episodes.keys()].some((k) => !prevKeys.has(k));
      if (hasNew) listItemsToUpdate++;
    }
  }
  const watchesSkipped = events.length - watchesToWrite;

  // Watchlist: add only works not already tracked in ANY existing list, and not
  // among the history works this run imports (a watched show shouldn't re-enter
  // the watchlist).
  const trackedKeys = new Set<string>(itemByTmdb.keys());
  for (const w of works) trackedKeys.add(w.key);
  const watchlistToCreate = watchlistEntries.filter(
    (e) => !trackedKeys.has(workKey(e.tmdbId)),
  );
  const watchlistSkipped = watchlistEntries.length - watchlistToCreate.length;

  const counts: ImportCounts = {
    events: events.length,
    shows: works.length,
    moviesSkipped: { ...parsed.moviesSkipped },
    listItemsToCreate,
    listItemsToUpdate,
    watchesToWrite,
    watchesSkipped,
    watchlistParsed: watchlistEntries.length,
    watchlistToCreate: watchlistToCreate.length,
    watchlistSkipped,
    tmdbCallsNeeded: agent && opts.prefetch ? getTmdbCallCount() : tmdbNeeded,
  };

  return {
    parsed,
    itemByTmdb,
    existingWatchKeys,
    existingLists,
    watchlistToCreate,
    counts,
    diary,
  };
}

/**
 * The shelf lists a plan may write into (ensureList creates one only when an
 * item goes in it): the two show lists when there are shows (which one is
 * decided per show, from TMDB), and the TV watchlist when it gets an entry.
 * Never a movie list.
 */
export function planListTypes(plan: Pick<ImportPlan, "counts" | "watchlistToCreate">): Set<ListType> {
  const c = plan.counts;
  const out = new Set<ListType>();
  if (c.shows > 0) {
    out.add("currently_watching_tv_shows");
    out.add("watched_tv_shows");
  }
  if (plan.watchlistToCreate.length > 0) out.add("tv_show_watchlist");
  return out;
}

/**
 * The plan's cost against the account's write budget, in points
 * (src/lib/atproto/writeBudget): a create per play and per watchlist item, a
 * create or an update per show's shelf item (one per show, however many
 * plays), and up to one create per shelf list the plan writes into that is
 * not there yet.
 */
export function planPoints(plan: Pick<ImportPlan, "counts" | "existingLists" | "watchlistToCreate">): number {
  const c = plan.counts;
  const existing = new Set(plan.existingLists.map((l) => l.value.listType));
  const listsMissing = [...planListTypes(plan)].filter((t) => !existing.has(t)).length;
  return (
    (c.watchesToWrite + c.listItemsToCreate + c.watchlistToCreate + listsMissing) * POINTS.create +
    c.listItemsToUpdate * POINTS.update
  );
}

export interface ImportProgress {
  phase: "listItems" | "watches" | "watchlist" | "done";
  listItemsDone: number;
  listItemsTotal: number;
  watchesWritten: number;
  watchesTotal: number;
  watchlistWritten: number;
  watchlistTotal: number;
  // While waiting for the account's write budget (src/lib/atproto/writeBudget):
  // when writing resumes (epoch ms) and which limit it waits on.
  rateLimitedUntil: number | null;
  pausedReason: WaitReason | null;
}

export interface ImportResult {
  listItemsProcessed: number;
  watchesWritten: number;
  watchlistWritten: number;
  watchesSkipped: number;
  missingSubject: number;
  failures: number;
  elapsedMs: number;
}

/**
 * How hard an import leans on TMDB and the PDS. Unset fields keep the
 * defaults (4 TMDB fetches at once, 250 ms between diary batches, no other
 * pauses); the web route slows guests' imports with GUEST_PACE
 * (src/lib/import/job.ts).
 */
export interface ImportPace {
  tmdbConcurrency?: number;
  tmdbPauseMs?: number;
  batchPauseMs?: number;
  writePauseMs?: number;
}

export interface ExecuteOptions {
  log?: Logger;
  onProgress?: (progress: ImportProgress) => void;
  pace?: ImportPace;
}

function pause(ms: number | undefined): Promise<void> {
  return ms && ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

export async function executeImport(
  agent: Agent,
  did: string,
  plan: ImportPlan,
  opts: ExecuteOptions = {},
): Promise<ImportResult> {
  const log = opts.log ?? noop;
  const pace = opts.pace ?? {};
  const { events, rewatchFlags, works } = plan.parsed;
  const { itemByTmdb, existingWatchKeys, existingLists, watchlistToCreate } =
    plan;

  const listUriCache = new Map<ListType, string>();

  const progress: ImportProgress = {
    phase: "listItems",
    listItemsDone: 0,
    listItemsTotal: works.length,
    watchesWritten: 0,
    watchesTotal: plan.counts.watchesToWrite,
    watchlistWritten: 0,
    watchlistTotal: watchlistToCreate.length,
    rateLimitedUntil: null,
    pausedReason: null,
  };
  const emit = () => opts.onProgress?.({ ...progress });
  // The server refused a write (429): withRateLimit sleeps out its reset.
  const onWait = (waitMs: number) => {
    progress.rateLimitedUntil = budgetNow() + waitMs;
    progress.pausedReason = "server";
    log(`  rate-limited; waiting ${Math.ceil(waitMs / 1000)}s...`);
    emit();
  };
  const clearWait = () => {
    if (progress.rateLimitedUntil !== null) {
      progress.rateLimitedUntil = null;
      progress.pausedReason = null;
      emit();
    }
  };
  // Before each write: wait while writing would eat into the reserve left for
  // interactive logging (src/lib/atproto/writeBudget), then say how many
  // points may go now.
  const budget = (minPoints: number) =>
    waitForBulkBudget(did, minPoints, {
      onWait: (until, reason) => {
        progress.rateLimitedUntil = until;
        progress.pausedReason = reason;
        log(`  write budget low (${reason}); waiting ${Math.ceil((until - budgetNow()) / 1000)}s...`);
        emit();
      },
      onResume: clearWait,
    });

  const started = Date.now();
  let failures = 0;
  emit();

  // TMDB details drive the target list + display fields; cache-guarded so the
  // CLI's earlier prefetch is a no-op and the web route (which skips prefetch in
  // computePlan) fetches here.
  await prefetchDetails(works, {
    log,
    onError: (m) => log(`  ! ${m}`),
    concurrency: pace.tmdbConcurrency,
    pauseMs: pace.tmdbPauseMs,
  });

  // --- phase 1: listItems (individual writes -> strongRef per work) ---
  log("\nPhase 1: upserting listItems...");
  const subjectByWork = new Map<string, StrongRef>();
  let done = 0;
  for (const g of works) {
    done++;
    const detail = getCachedDetail(g.tmdbId);
    const existing = itemByTmdb.get(g.key);
    // A show already on the account's watchlist stays there: its plays add
    // watchedEpisodes to the same item, never move it (finishing an old
    // season doesn't mean the new one was watched; moved, the show would sit
    // caught up in Currently Watching, on no list the owner looks at). Any
    // other show goes where its episodes say (targetListType), as before.
    const keepWatchlist = existing?.value.listType === "tv_show_watchlist";
    const listType: ListType = keepWatchlist ? "tv_show_watchlist" : targetListType(g, detail);
    const listUri =
      keepWatchlist && typeof existing.value.listUri === "string"
        ? existing.value.listUri
        : await ensureList(agent, did, listType, existingLists, listUriCache);
    const newEps = [...g.episodes.values()];

    try {
      if (!existing) {
        const value = buildListItemValue(
          g,
          detail,
          listUri,
          listType,
          new Date().toISOString(),
          newEps,
        );
        await budget(POINTS.create);
        const created = await withRateLimit(
          () =>
            writeCreate(agent, PUBLIC_REPO, {
              repo: did,
              collection: LIST_ITEM_COLLECTION,
              record: value,
              validate: false,
            }),
          { onWait },
        );
        clearWait();
        subjectByWork.set(g.key, { uri: created.uri, cid: created.cid });
      } else {
        const prevEps =
          (existing.value.watchedEpisodes as WatchedEpisode[] | undefined) ?? [];
        const merged = mergeEpisodes(prevEps, newEps);
        const hasNew = merged.length > prevEps.length;
        const rkey = existing.uri.split("/").pop() as string;
        if (!hasNew) {
          // nothing new to merge; reuse the existing strongRef, skip the write
          subjectByWork.set(g.key, { uri: existing.uri, cid: existing.cid });
        } else {
          const value = buildListItemValue(
            g,
            detail,
            listUri,
            listType,
            typeof existing.value.addedAt === "string"
              ? existing.value.addedAt
              : new Date().toISOString(),
            merged,
          );
          await budget(POINTS.update);
          const put = await withRateLimit(
            () =>
              writePut(agent, PUBLIC_REPO, {
                repo: did,
                collection: LIST_ITEM_COLLECTION,
                rkey,
                record: value,
                validate: false,
              }),
            { onWait },
          );
          clearWait();
          subjectByWork.set(g.key, { uri: put.uri, cid: put.cid });
        }
      }
    } catch (err) {
      failures++;
      log(`  ! listItem failed for ${g.key}: ${(err as Error).message}`);
    }
    progress.listItemsDone = done;
    emit();
    await pause(pace.writePauseMs);
    if (done % 50 === 0 || done === works.length)
      log(`  listItems: ${done}/${works.length}`);
  }

  // --- phase 2: watch records (applyWrites, batched) ---
  progress.phase = "watches";
  emit();
  log("\nPhase 2: writing watch diary records...");
  const writes: BatchCreate[] = [];
  let missingSubject = 0;
  const keys = eventWatchKeys(events, rewatchFlags);
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const subject = subjectByWork.get(workKey(ev.workTmdbId));
    const planned = !existingWatchKeys.has(keys[i]);
    if (!subject) {
      if (planned) missingSubject++; // its listItem failed; can't write the diary entry
      continue;
    }
    if (!planned) continue;
    const value = buildWatchValue(ev, rewatchFlags[i], subject);
    writes.push({
      collection: WATCH_COLLECTION,
      value,
    });
  }

  // Batches sized to the budget: never more than the points the reserve
  // leaves (src/lib/atproto/writeBudget), never more than WRITE_BATCH.
  let written = 0;
  for (let i = 0; i < writes.length; ) {
    const allowed = await budget(POINTS.create);
    const n = Math.max(1, Math.min(WRITE_BATCH, Math.floor(allowed / POINTS.create)));
    const batch = writes.slice(i, i + n);
    i += batch.length;
    try {
      await withRateLimit(
        () =>
          applyWritesCreate(agent, plan.diary, {
            repo: did,
            validate: false,
            creates: batch,
          }),
        { onWait },
      );
      clearWait();
      written += batch.length;
      progress.watchesWritten = written;
      emit();
      log(`  watches: ${written}/${writes.length}`);
      await pause(pace.batchPauseMs ?? 250);
    } catch (err) {
      failures += batch.length;
      log(`  ! batch failed: ${(err as Error).message}`);
    }
  }

  // --- phase 3: watchlist listItems (create-only; idempotent via skip) ---
  progress.phase = "watchlist";
  emit();
  let wlWritten = 0;
  if (watchlistToCreate.length > 0) {
    log("\nPhase 3: writing watchlist listItems...");
    log(
      `  fetching TMDB details for ${watchlistToCreate.length} watchlist works...`,
    );
    await prefetchDetails(watchlistToCreate.map(watchlistGroup), {
      log,
      onError: (m) => log(`  ! ${m}`),
      concurrency: pace.tmdbConcurrency,
      pauseMs: pace.tmdbPauseMs,
    });
    for (const entry of watchlistToCreate) {
      const g = watchlistGroup(entry);
      const detail = getCachedDetail(g.tmdbId);
      const listType: ListType = "tv_show_watchlist";
      const listUri = await ensureList(
        agent,
        did,
        listType,
        existingLists,
        listUriCache,
      );
      try {
        const value = buildListItemValue(
          g,
          detail,
          listUri,
          listType,
          entry.listedAt,
          [],
        );
        await budget(POINTS.create);
        await withRateLimit(
          () =>
            writeCreate(agent, PUBLIC_REPO, {
              repo: did,
              collection: LIST_ITEM_COLLECTION,
              record: value,
              validate: false,
            }),
          { onWait },
        );
        clearWait();
        wlWritten++;
      } catch (err) {
        failures++;
        log(`  ! watchlist item failed for ${g.key}: ${(err as Error).message}`);
      }
      progress.watchlistWritten = wlWritten;
      emit();
      await pause(pace.writePauseMs);
      if (wlWritten % 50 === 0 || wlWritten === watchlistToCreate.length)
        log(`  watchlist: ${wlWritten}/${watchlistToCreate.length}`);
    }
  }

  progress.phase = "done";
  emit();

  return {
    listItemsProcessed: works.length,
    watchesWritten: written,
    watchlistWritten: wlWritten,
    watchesSkipped: plan.counts.watchesSkipped,
    missingSubject,
    failures,
    elapsedMs: Date.now() - started,
  };
}
