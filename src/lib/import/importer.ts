/**
 * Import orchestration shared by the CLI and the web API route. TV only:
 * parse.ts has already left the export's movies out (moviesSkipped).
 *
 *   computePlan  — reads existing records for idempotency and diffs the export
 *                  against them (create/update/skip counts). Pure read side.
 *   executeImport — the write phases (listItems, watch diary via batched
 *                  applyWrites, watchlist, custom lists, ratings), driven off
 *                  the plan; scope "lists" runs only the custom lists, scope
 *                  "ratings" only the ratings.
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
  RatingEntry,
  RatingsSkipped,
  TraktCustomList,
  WatchlistEntry,
  WatchedEpisode,
} from "./parse.ts";
import { watchlistGroup, workKey } from "./parse.ts";
import { isTvMediaType } from "../mediaType.ts";
import {
  MAX_CUSTOM_LISTS,
  MAX_LIST_ITEMS,
  clampListName,
  customListItemRecord,
  customListRecord,
  isCustomListRecord,
  isShelfListType,
  customItemRkey,
  itemTmdbId,
  listNameKey,
  listImportSource,
  TRAKT_SERVICE,
  rkeyOf,
  shelfItemRkey,
  WATCHED_LIST_TYPE,
  WATCHING_LIST_TYPE,
  WATCHLIST_LIST_TYPE,
} from "../lists.ts";
import { ensureOwnLists, readListRecords } from "../atproto/listCopy.ts";
import { sessionCanRate } from "../atproto/ratings.ts";
import { RATING_COLLECTION, buildRatingRecord, ratingRkey } from "../ratings.ts";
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
  // The export's custom lists (src/lib/lists.ts): what would be created/added.
  lists: ListCounts;
  // The export's show and season ratings (src/lib/ratings.ts).
  ratings: RatingCounts;
  tmdbCallsNeeded: number;
}

/**
 * The ratings side of the plan, in counts ("Ratings: 12 shows · 30
 * seasons"). A subject the account has rated already (any record at its
 * key, e.g. a rating changed in tvlog) is never overwritten.
 */
export interface RatingCounts {
  // Show and season ratings in the export (one per subject).
  shows: number;
  seasons: number;
  // Ratings to create (0 when the session can't write ratings), and of the
  // ratings the account lacks, how many are shows and seasons.
  toCreate: number;
  showsToCreate: number;
  seasonsToCreate: number;
  // Subjects the account already rated: skipped.
  existing: number;
  // Ratings left out because this sign-in can't write ratings (an OAuth
  // token granted before ratings existed); the rest of the import runs.
  needSignIn: number;
  // Left out of the export: episode ratings (not imported yet), movie
  // ratings (TV only), entries without a show TMDB id, ratings not 1-10.
  episodesSkipped: number;
  moviesSkipped: number;
  noTmdb: number;
  invalid: number;
}

/** The custom-list side of the plan, in counts (the preview's "N lists, M shows"). */
export interface ListCounts {
  // Custom lists in the export, and how many hold at least one show.
  found: number;
  withShows: number;
  // Lists to create, and lists the account already has (same name): reused.
  toCreate: number;
  existing: number;
  // Shows to add across all lists, and shows already on their list.
  showsToAdd: number;
  showsAlready: number;
  // Lists with no show at all (only movies, people...): not created.
  moviesOnly: number;
  // Entries: movies left out; seasons/episodes taken as their show; other
  // (people, no TMDB id) left out.
  movies: number;
  mappedToShow: number;
  other: number;
  // Lists with shows that are private on Trakt (tvlog lists are public).
  private: number;
  // Lists not created because the account would pass MAX_CUSTOM_LISTS, and
  // shows not added because a list would pass MAX_LIST_ITEMS.
  overLimit: number;
  showsOverLimit: number;
  // Existing lists, found by name or by their shows, that get their Trakt
  // id stored (importedFrom; optional for counts from before it).
  toTag?: number;
}

/** One custom list as the import will write it. */
export interface ListPlan {
  name: string;
  // Trakt's privacy for the list ("private", "public", ...).
  privacy: string;
  // The account's existing custom list for it (reused), or null: created.
  // Found by its Trakt id (importedFrom), else by name, else as the one list
  // holding exactly the same shows (a list renamed before ids were stored).
  uri: string | null;
  // The Trakt list's id: stored on a created list (importedFrom), and added
  // to a matched list that doesn't carry it yet (`tagValue`: its record).
  traktId?: string;
  tagValue?: Record<string, unknown>;
  // Where that existing list lives when it isn't the public repo (a Friends
  // or Private list, src/lib/listHomes.ts): its shows are added there. New
  // lists are always public.
  dest?: WriteDestination;
  toAdd: WatchlistEntry[];
  already: number;
}

/**
 * What to write: everything, only the custom lists, or only the ratings (the
 * last two: no plays, shelves or watchlist, and no TMDB lookups for the
 * history's shows).
 */
export type ImportScope = "all" | "lists" | "ratings";

export interface ImportPlan {
  parsed: ParsedExport;
  itemByTmdb: Map<string, RepoRecord>;
  existingWatchKeys: Set<string>;
  existingLists: RepoRecord[];
  watchlistToCreate: WatchlistEntry[];
  listPlans: ListPlan[];
  // Ratings the account has no record for yet, to create at their keys.
  ratingsToCreate: RatingEntry[];
  counts: ImportCounts;
  // Where the diary (at.stim.tv.log) records live: read for
  // idempotency here and written to by executeImport. The shelf
  // (lists/listItems) always stays on the public repo.
  diary: WriteDestination;
}

export interface ComputePlanOptions {
  prefetch?: boolean;
  log?: Logger;
  // Diary destination from resolveRouting (the diary space for spaces
  // accounts). Defaults to the public repo.
  diary?: WriteDestination;
  // The account's Friends / Private lists (read by the server, which can
  // reach its spaces; the CLI passes none): their names count against the
  // limit and are matched like public ones, and a matched list gets its new
  // shows in its own home, never the public repo.
  otherHomes?: { dest: WriteDestination; lists: RepoRecord[]; items: RepoRecord[] }[];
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
    // The account's lists as readers see them: its own, with its Popfeed
    // shelves merged in (src/lib/sources). A show shown from Popfeed is
    // updated into tvlog's own item, as any write does.
    const current = await readListRecords(agent, did);
    existingItems = current.items;
    existingLists = current.lists;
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

  const { ratingsToCreate, counts: ratingCounts } = await planRatings(agent, did, parsed.ratings ?? [], parsed.ratingsSkipped);
  if (agent && ratingCounts.shows + ratingCounts.seasons > 0) {
    log(
      `  ratings: ${ratingCounts.toCreate} to create, ${ratingCounts.existing} already rated` +
        (ratingCounts.needSignIn > 0 ? `, ${ratingCounts.needSignIn} need a new sign-in` : ""),
    );
  }

  const others = opts.otherHomes ?? [];
  const { plans: listPlans, counts: listCounts } = planCustomLists(
    parsed.customLists ?? [],
    [...existingLists, ...others.flatMap((h) => h.lists)],
    [...existingItems, ...others.flatMap((h) => h.items)],
  );
  // A matched list outside the public repo keeps its home.
  const homeOf = new Map<string, WriteDestination>();
  for (const h of others) for (const l of h.lists) homeOf.set(l.uri, h.dest);
  for (const p of listPlans) {
    const d = p.uri ? homeOf.get(p.uri) : undefined;
    if (d) p.dest = d;
  }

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
    lists: listCounts,
    ratings: ratingCounts,
    tmdbCallsNeeded: agent && opts.prefetch ? getTmdbCallCount() : tmdbNeeded,
  };

  return {
    parsed,
    itemByTmdb,
    existingWatchKeys,
    existingLists,
    watchlistToCreate,
    listPlans,
    ratingsToCreate,
    counts,
    diary,
  };
}

/** No ratings at all (an export without them, or a stored job from before). */
export function emptyRatingCounts(): RatingCounts {
  return {
    shows: 0,
    seasons: 0,
    toCreate: 0,
    showsToCreate: 0,
    seasonsToCreate: 0,
    existing: 0,
    needSignIn: 0,
    episodesSkipped: 0,
    moviesSkipped: 0,
    noTmdb: 0,
    invalid: 0,
  };
}

/**
 * The export's ratings against the account's: a create for each subject
 * with no record at its key yet. Any record there counts (even one tvlog
 * can't read), so a create never collides and a rating changed in tvlog is
 * never overwritten. A session that can't write ratings plans none (counted
 * in needSignIn); without an agent (the CLI's dry run) the account is empty.
 */
/**
 * `plan` with its ratings planned again against the account as it is now
 * (the same rules as computePlan): a preview made with a sign-in that
 * couldn't write ratings (needSignIn) becomes one that writes them once the
 * account has signed in again, with no new upload and nothing else redone.
 */
export async function replanRatings(agent: Agent, did: string, plan: ImportPlan): Promise<ImportPlan> {
  const { ratingsToCreate, counts } = await planRatings(agent, did, plan.parsed.ratings ?? [], plan.parsed.ratingsSkipped);
  return { ...plan, ratingsToCreate, counts: { ...plan.counts, ratings: counts } };
}

async function planRatings(
  agent: Agent | null,
  did: string,
  ratings: RatingEntry[],
  skipped: RatingsSkipped | undefined,
): Promise<{ ratingsToCreate: RatingEntry[]; counts: RatingCounts }> {
  const counts = emptyRatingCounts();
  counts.episodesSkipped = skipped?.episodes ?? 0;
  counts.moviesSkipped = skipped?.movies ?? 0;
  counts.noTmdb = skipped?.noTmdb ?? 0;
  counts.invalid = skipped?.invalid ?? 0;
  for (const r of ratings) {
    if (r.season === null) counts.shows++;
    else counts.seasons++;
  }
  if (ratings.length === 0) return { ratingsToCreate: [], counts };
  const have = new Set<string>();
  let canRate = true;
  if (agent) {
    for (const r of await listAllRecords(agent, did, RATING_COLLECTION)) have.add(rkeyOf(r.uri));
    canRate = await sessionCanRate(agent);
  }
  const missing: RatingEntry[] = [];
  for (const r of ratings) {
    if (have.has(ratingRkey({ tmdbId: r.tmdbId, season: r.season, episode: null }))) counts.existing++;
    else missing.push(r);
  }
  for (const r of missing) {
    if (r.season === null) counts.showsToCreate++;
    else counts.seasonsToCreate++;
  }
  if (!canRate) {
    counts.needSignIn = missing.length;
    return { ratingsToCreate: [], counts };
  }
  counts.toCreate = missing.length;
  return { ratingsToCreate: missing, counts };
}

/**
 * The export's custom lists against the account's (pure). A Trakt list with
 * at least one show becomes a tvlog custom list of the same name; one the
 * account already has (same name, case-insensitive: listNameKey) is reused,
 * and only its missing shows are added, so a re-import adds nothing twice.
 * Two Trakt lists with one name merge. Lists without a show are not created.
 * Shelf items are never consulted: a show on a shelf can be on a list too.
 */
export function planCustomLists(
  lists: TraktCustomList[],
  existingLists: RepoRecord[],
  existingItems: RepoRecord[],
): { plans: ListPlan[]; counts: ListCounts } {
  const counts: ListCounts = {
    found: lists.length,
    withShows: 0,
    toCreate: 0,
    existing: 0,
    showsToAdd: 0,
    showsAlready: 0,
    moviesOnly: 0,
    movies: 0,
    mappedToShow: 0,
    other: 0,
    private: 0,
    overLimit: 0,
    showsOverLimit: 0,
    toTag: 0,
  };
  const custom = existingLists.filter((l) => isCustomListRecord(l.value));
  const byKey = new Map<string, RepoRecord>();
  const byTrakt = new Map<string, RepoRecord>();
  // Oldest first, so where several match, the oldest wins.
  const oldestFirst = [...custom].sort((a, b) => String(a.value.createdAt ?? "").localeCompare(String(b.value.createdAt ?? "")));
  for (const l of oldestFirst) {
    const name = typeof l.value.name === "string" ? l.value.name : "";
    const key = listNameKey(name);
    // The oldest of same-named lists (another client may allow duplicates).
    if (key && !byKey.has(key)) byKey.set(key, l);
    const src = listImportSource(l.value);
    if (src?.service === TRAKT_SERVICE && !byTrakt.has(src.id)) byTrakt.set(src.id, l);
  }
  const onList = new Map<string, Set<number>>();
  for (const it of existingItems) {
    const uri = it.value.listUri;
    if (typeof uri !== "string" || isShelfListType(it.value.listType)) continue;
    const id = itemTmdbId(it.value);
    if (id === null) continue;
    let set = onList.get(uri);
    if (!set) onList.set(uri, (set = new Set()));
    set.add(id);
  }

  // The one existing custom list holding exactly this export list's shows
  // (none when no list or more than one does).
  const showKey = (ids: Iterable<number>) => [...new Set(ids)].sort((a, b) => a - b).join(",");
  const bySet = new Map<string, RepoRecord[]>();
  for (const l of oldestFirst) {
    const ids = onList.get(l.uri);
    if (!ids || ids.size === 0) continue;
    const k = showKey(ids);
    bySet.set(k, [...(bySet.get(k) ?? []), l]);
  }
  const sameShows = (l: TraktCustomList): RepoRecord | undefined => {
    if (l.shows.length === 0) return undefined;
    const hits = bySet.get(showKey(l.shows.map((s) => s.tmdbId)));
    return hits && hits.length === 1 ? hits[0] : undefined;
  };

  const plans = new Map<string, ListPlan>();
  let listsAfter = custom.length;
  for (const l of lists) {
    counts.movies += l.movies;
    counts.mappedToShow += l.mappedToShow;
    counts.other += l.other;
    if (l.shows.length === 0) {
      counts.moviesOnly++;
      continue;
    }
    counts.withShows++;
    if (l.privacy === "private") counts.private++;
    const name = clampListName(l.name) || "Untitled list";
    // Which existing list this is: by Trakt id, else by name, else the one
    // custom list with exactly this list's shows (renamed before ids were
    // stored). Plans are keyed by that list, so two export lists that find
    // the same one fill it once.
    const match = (l.traktId ? byTrakt.get(l.traktId) : undefined) ?? byKey.get(listNameKey(name)) ?? sameShows(l) ?? null;
    const key = match ? `uri:${match.uri}` : `name:${listNameKey(name)}`;
    let plan = plans.get(key);
    if (!plan) {
      if (!match) {
        if (listsAfter >= MAX_CUSTOM_LISTS) {
          counts.overLimit++;
          continue;
        }
        listsAfter++;
      }
      const tagged = match ? listImportSource(match.value) : null;
      plan = {
        name,
        privacy: l.privacy,
        uri: match?.uri ?? null,
        toAdd: [],
        already: 0,
        ...(l.traktId ? { traktId: l.traktId } : {}),
        // A matched list without the id gets it (one update), so a rename
        // later can't hide it from the next import.
        ...(match && l.traktId && !tagged ? { tagValue: match.value } : {}),
      };
      plans.set(key, plan);
    } else if (l.privacy === "private") {
      plan.privacy = "private";
    }
    const have = plan.uri ? (onList.get(plan.uri) ?? new Set<number>()) : new Set<number>();
    const planned = new Set(plan.toAdd.map((e) => e.tmdbId));
    for (const show of l.shows) {
      if (have.has(show.tmdbId)) {
        plan.already++;
        continue;
      }
      if (planned.has(show.tmdbId)) continue;
      if (have.size + plan.toAdd.length >= MAX_LIST_ITEMS) {
        counts.showsOverLimit++;
        continue;
      }
      planned.add(show.tmdbId);
      plan.toAdd.push(show);
    }
  }
  const out = [...plans.values()];
  for (const p of out) {
    if (p.uri) counts.existing++;
    else counts.toCreate++;
    counts.showsToAdd += p.toAdd.length;
    if (p.tagValue) counts.toTag = (counts.toTag ?? 0) + 1;
    counts.showsAlready += p.already;
  }
  return { plans: out, counts };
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
    out.add(WATCHING_LIST_TYPE);
    out.add(WATCHED_LIST_TYPE);
  }
  if (plan.watchlistToCreate.length > 0) out.add(WATCHLIST_LIST_TYPE);
  return out;
}

/**
 * The plan's cost against the account's write budget, in points
 * (src/lib/atproto/writeBudget): a create per play and per watchlist item, a
 * create or an update per show's shelf item (one per show, however many
 * plays), and up to one create per shelf list the plan writes into that is
 * not there yet, plus a create per custom list and show added to one, and
 * a create per rating.
 */
/**
 * What a run of `scope` over a plan with these counts writes besides
 * ratings: plays, shelf items and the watchlist ("history", scope "all"
 * only) and custom lists (scopes "all" and "lists"), each only when the plan
 * found something to write. A run with neither writes only ratings: it
 * touches no list, so it needs only the rating grant (the start route and
 * resume ask for the lists grant only when this says so).
 */
export function importWork(
  scope: ImportScope,
  c: Pick<ImportCounts, "watchesToWrite" | "listItemsToCreate" | "listItemsToUpdate" | "watchlistToCreate"> & { lists?: Pick<ListCounts, "toCreate" | "showsToAdd" | "toTag"> },
): { history: boolean; lists: boolean } {
  const history = scope === "all" && c.watchesToWrite + c.listItemsToCreate + c.listItemsToUpdate + c.watchlistToCreate > 0;
  const lists = scope !== "ratings" && (c.lists?.toCreate ?? 0) + (c.lists?.showsToAdd ?? 0) + (c.lists?.toTag ?? 0) > 0;
  return { history, lists };
}

/** Whether a run must be able to write the lists (see importWork). */
export function importNeedsListGrant(scope: ImportScope, counts: unknown): boolean {
  if (scope === "ratings") return false;
  if (!counts || typeof counts !== "object") return true;
  const w = importWork(scope, counts as ImportCounts);
  return w.history || w.lists;
}

export function planPoints(
  plan: Pick<ImportPlan, "counts" | "existingLists" | "watchlistToCreate">,
  scope: ImportScope = "all",
): number {
  const c = plan.counts;
  const lists = c.lists ? (c.lists.toCreate + c.lists.showsToAdd) * POINTS.create : 0;
  // Counts stored by a build from before ratings have none.
  const ratings = (c.ratings?.toCreate ?? 0) * POINTS.create;
  if (scope === "lists") return lists;
  if (scope === "ratings") return ratings;
  const existing = new Set(plan.existingLists.map((l) => l.value.listType));
  const listsMissing = [...planListTypes(plan)].filter((t) => !existing.has(t)).length;
  return (
    (c.watchesToWrite + c.listItemsToCreate + c.watchlistToCreate + listsMissing) * POINTS.create +
    c.listItemsToUpdate * POINTS.update +
    lists +
    ratings
  );
}

export interface ImportProgress {
  phase: "listItems" | "watches" | "watchlist" | "lists" | "ratings" | "done";
  listItemsDone: number;
  listItemsTotal: number;
  watchesWritten: number;
  watchesTotal: number;
  watchlistWritten: number;
  watchlistTotal: number;
  // Custom lists: shows added to them (and lists created along the way).
  listsWritten: number;
  listsTotal: number;
  // Ratings created.
  ratingsWritten: number;
  ratingsTotal: number;
  // While waiting for the account's write budget (src/lib/atproto/writeBudget):
  // when writing resumes (epoch ms) and which limit it waits on.
  rateLimitedUntil: number | null;
  pausedReason: WaitReason | null;
}

export interface ImportResult {
  listItemsProcessed: number;
  watchesWritten: number;
  watchlistWritten: number;
  // Custom lists created, and shows added to custom lists.
  listsCreated: number;
  listShowsWritten: number;
  // Ratings created, and ratings left out because this sign-in can't write
  // ratings (RatingCounts.needSignIn).
  ratingsWritten: number;
  ratingsNeedSignIn: number;
  watchesSkipped: number;
  missingSubject: number;
  failures: number;
  // failures split by kind (writeFailureKind): transient ones (network,
  // server errors, rate limit) are worth another pass; permanent ones (the
  // record refused) are not.
  failedTransient: number;
  failedPermanent: number;
  elapsedMs: number;
}

/**
 * Whether a failed write is worth retrying. Permanent: the server answered
 * that the request itself is wrong or not allowed (400 InvalidRecord /
 * InvalidRequest, 403, 413, 422). Everything else (no response, 5xx, a
 * rate limit outlasting withRateLimit, an expired token) is transient.
 */
export function writeFailureKind(err: unknown): "transient" | "permanent" {
  const e = err as { status?: unknown; error?: unknown } | null;
  const status = typeof e?.status === "number" ? e.status : null;
  if (e?.error === "InvalidRecord" || e?.error === "InvalidRequest") return "permanent";
  if (status === 400 || status === 403 || status === 413 || status === 422) return "permanent";
  return "transient";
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
  // "lists": only the custom lists; "ratings": only the ratings (phases 1-3
  // are skipped for both: no plays, shelf items or watchlist are read from
  // TMDB or written). Default "all".
  scope?: ImportScope;
  log?: Logger;
  onProgress?: (progress: ImportProgress) => void;
  pace?: ImportPace;
  // Aborted when the server is stopping (src/lib/import/resume.ts): no new
  // write starts after it; executeImport rejects with ImportStoppedError.
  // A write already sent may still land; the resumed job's plan finds it.
  signal?: AbortSignal;
}

/** executeImport stopped between writes because its signal was aborted. */
export class ImportStoppedError extends Error {
  constructor() {
    super("Import stopped");
    this.name = "ImportStoppedError";
  }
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
  const { existingWatchKeys, watchlistToCreate } = plan;

  const scope = opts.scope ?? "all";
  const ratingsToCreate = plan.ratingsToCreate ?? [];
  // What the plan found still to do. A re-upload of an export the account
  // already holds (only its ratings new) skips the history and list phases
  // entirely: no list gate, no shelf read, no TMDB lookups and no
  // writes, exactly as the "ratings" scope does.
  const work = importWork(scope, { ...plan.counts, watchlistToCreate: watchlistToCreate.length });
  // Plays, shelf items and the watchlist: scope "all", when there are any.
  const history = work.history;
  const withLists = work.lists;
  const ratingsOnly = !history && !withLists;

  // The account's lists move to at.stim.tv first (a no-op once done; refused
  // for a session that must sign in again), then the shelf items are read
  // again: the plan may have been made from what the copy would write. A
  // ratings-only run touches no list.
  let itemByTmdb = new Map<string, RepoRecord>();
  if (!ratingsOnly) {
    await ensureOwnLists(agent, did);
    const current = await readListRecords(agent, did);
    itemByTmdb = indexExistingItems(current.items);
  }

  const listShowsTotal = withLists ? plan.listPlans.reduce((n, p) => n + p.toAdd.length, 0) : 0;

  const progress: ImportProgress = {
    phase: history ? "listItems" : ratingsOnly ? "ratings" : "lists",
    listItemsDone: 0,
    listItemsTotal: history ? works.length : 0,
    watchesWritten: 0,
    watchesTotal: history ? plan.counts.watchesToWrite : 0,
    watchlistWritten: 0,
    watchlistTotal: history ? watchlistToCreate.length : 0,
    listsWritten: 0,
    listsTotal: listShowsTotal,
    ratingsWritten: 0,
    ratingsTotal: scope === "lists" ? 0 : ratingsToCreate.length,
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

  // Before every write: stop here when the server is going down.
  const stopIfAsked = () => {
    if (opts.signal?.aborted) throw new ImportStoppedError();
  };
  const guardedBudget = async (minPoints: number) => {
    stopIfAsked();
    const allowed = await budget(minPoints);
    stopIfAsked();
    return allowed;
  };

  const started = Date.now();
  let failures = 0;
  const failed = { transient: 0, permanent: 0 };
  const fail = (err: unknown, n = 1) => {
    failures += n;
    failed[writeFailureKind(err)] += n;
  };
  emit();

  let written = 0;
  let missingSubject = 0;
  let wlWritten = 0;
  if (history) {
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
      const keepWatchlist = existing?.value.listType === WATCHLIST_LIST_TYPE;
      const listType: ListType = keepWatchlist ? WATCHLIST_LIST_TYPE : targetListType(g, detail);
      const listUri =
        keepWatchlist && typeof existing.value.listUri === "string"
          ? existing.value.listUri
          : ensureList(did, listType);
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
          await guardedBudget(POINTS.create);
          const created = await withRateLimit(
            () =>
              writeCreate(agent, PUBLIC_REPO, {
                repo: did,
                collection: LIST_ITEM_COLLECTION,
                rkey: shelfItemRkey(g.tmdbId),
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
            await guardedBudget(POINTS.update);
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
        if (err instanceof ImportStoppedError) throw err;
        fail(err);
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
    for (let i = 0; i < writes.length; ) {
      const allowed = await guardedBudget(POINTS.create);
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
        if (err instanceof ImportStoppedError) throw err;
        fail(err, batch.length);
        log(`  ! batch failed: ${(err as Error).message}`);
      }
    }

    // --- phase 3: watchlist listItems (create-only; idempotent via skip) ---
    progress.phase = "watchlist";
    emit();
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
        const listType: ListType = WATCHLIST_LIST_TYPE;
        const listUri = ensureList(did, listType);
        try {
          const value = buildListItemValue(
            g,
            detail,
            listUri,
            listType,
            entry.listedAt,
            [],
          );
          await guardedBudget(POINTS.create);
          await withRateLimit(
            () =>
              writeCreate(agent, PUBLIC_REPO, {
                repo: did,
                collection: LIST_ITEM_COLLECTION,
                rkey: shelfItemRkey(g.tmdbId),
                record: value,
                validate: false,
              }),
            { onWait },
          );
          clearWait();
          wlWritten++;
        } catch (err) {
          if (err instanceof ImportStoppedError) throw err;
          fail(err);
          log(`  ! watchlist item failed for ${g.key}: ${(err as Error).message}`);
        }
        progress.watchlistWritten = wlWritten;
        emit();
        await pause(pace.writePauseMs);
        if (wlWritten % 50 === 0 || wlWritten === watchlistToCreate.length)
          log(`  watchlist: ${wlWritten}/${watchlistToCreate.length}`);
      }
    }
  }

  // --- phase 4: custom lists (create-only; idempotent via the plan) ---
  const lists = await writeCustomLists(agent, did, withLists ? plan.listPlans : [], {
    log,
    pace,
    budget: guardedBudget,
    onWait,
    clearWait,
    onItem: (n) => {
      progress.listsWritten = n;
      emit();
    },
    onStart: () => {
      progress.phase = "lists";
      emit();
    },
  });
  failures += lists.failures;
  failed.transient += lists.failedTransient;
  failed.permanent += lists.failedPermanent;

  // --- phase 5: ratings (applyWrites creates at their keys; idempotent via
  // the plan: a key the account has is never planned) ---
  let ratingsWritten = 0;
  const ratingWrites: BatchCreate[] =
    scope === "lists"
      ? []
      : ratingsToCreate.map((r) => {
          const subject = { tmdbId: r.tmdbId, season: r.season, episode: null };
          return {
            collection: RATING_COLLECTION,
            rkey: ratingRkey(subject),
            value: buildRatingRecord(subject, { rating: r.rating, title: r.title }, null),
          };
        });
  if (ratingWrites.length > 0) {
    progress.phase = "ratings";
    emit();
    log(`\nPhase 5: writing ${ratingWrites.length} ratings...`);
    for (let i = 0; i < ratingWrites.length; ) {
      const allowed = await guardedBudget(POINTS.create);
      const n = Math.max(1, Math.min(WRITE_BATCH, Math.floor(allowed / POINTS.create)));
      const batch = ratingWrites.slice(i, i + n);
      i += batch.length;
      try {
        await withRateLimit(
          () => applyWritesCreate(agent, PUBLIC_REPO, { repo: did, validate: false, creates: batch }),
          { onWait },
        );
        clearWait();
        ratingsWritten += batch.length;
        progress.ratingsWritten = ratingsWritten;
        emit();
        log(`  ratings: ${ratingsWritten}/${ratingWrites.length}`);
        await pause(pace.batchPauseMs ?? 250);
      } catch (err) {
        if (err instanceof ImportStoppedError) throw err;
        fail(err, batch.length);
        log(`  ! ratings batch failed: ${(err as Error).message}`);
      }
    }
  }
  const ratingsNeedSignIn = scope === "lists" ? 0 : (plan.counts.ratings?.needSignIn ?? 0);
  if (ratingsNeedSignIn > 0) log(`\n${ratingsNeedSignIn} ratings left out: this sign-in can't write ratings.`);

  progress.phase = "done";
  emit();

  return {
    listItemsProcessed: scope === "all" ? works.length : 0,
    watchesWritten: written,
    watchlistWritten: wlWritten,
    listsCreated: lists.created,
    listShowsWritten: lists.written,
    ratingsWritten,
    ratingsNeedSignIn,
    watchesSkipped: scope === "all" ? plan.counts.watchesSkipped : 0,
    missingSubject,
    failures,
    failedTransient: failed.transient,
    failedPermanent: failed.permanent,
    elapsedMs: Date.now() - started,
  };
}

/**
 * Phase 4: each planned custom list, created when the account has none of
 * that name, then its missing shows added (one listItem each, addedAt =
 * when it was put on the Trakt list). Display fields come from TMDB (the
 * import's cache); a show TMDB can't describe is still added with the
 * export's title.
 */
async function writeCustomLists(
  agent: Agent,
  did: string,
  plans: ListPlan[],
  io: {
    log: Logger;
    pace: ImportPace;
    budget: (minPoints: number) => Promise<number>;
    onWait: (waitMs: number) => void;
    clearWait: () => void;
    onItem: (written: number) => void;
    onStart: () => void;
  },
): Promise<{ created: number; written: number; failures: number; failedTransient: number; failedPermanent: number }> {
  const out = { created: 0, written: 0, failures: 0, failedTransient: 0, failedPermanent: 0 };
  const fail = (err: unknown, n = 1) => {
    out.failures += n;
    if (writeFailureKind(err) === "transient") out.failedTransient += n;
    else out.failedPermanent += n;
  };
  const todo = plans.filter((p) => p.toAdd.length > 0 || p.uri === null || p.tagValue !== undefined);
  if (todo.length === 0) return out;
  io.onStart();
  io.log(`\nPhase 4: writing ${todo.length} custom lists...`);
  const shows = todo.flatMap((p) => p.toAdd);
  await prefetchDetails(shows.map(watchlistGroup), {
    log: io.log,
    onError: (m) => io.log(`  ! ${m}`),
    concurrency: io.pace.tmdbConcurrency,
    pauseMs: io.pace.tmdbPauseMs,
  });
  for (const p of todo) {
    let uri = p.uri;
    // A list matched by name or shows that doesn't carry its Trakt id yet:
    // add it (the record's other fields kept), so a later rename can't hide
    // it from the next import. A failure here only costs that.
    if (uri && p.tagValue && p.traktId) {
      try {
        await io.budget(POINTS.update);
        const record = { ...p.tagValue, importedFrom: { service: TRAKT_SERVICE, id: p.traktId } };
        await withRateLimit(
          () => writePut(agent, p.dest ?? PUBLIC_REPO, { repo: did, collection: LIST_COLLECTION, rkey: rkeyOf(uri!), record, validate: false }),
          { onWait: io.onWait },
        );
        io.clearWait();
      } catch (err) {
        if (err instanceof ImportStoppedError) throw err;
        io.log(`  ! list id not stored: ${(err as Error).message}`);
      }
    }
    if (!uri) {
      try {
        await io.budget(POINTS.create);
        const created = await withRateLimit(
          () =>
            writeCreate(agent, PUBLIC_REPO, {
              repo: did,
              collection: LIST_COLLECTION,
              record: customListRecord(
                p.name,
                new Date().toISOString(),
                p.traktId ? { service: TRAKT_SERVICE, id: p.traktId } : undefined,
              ),
              validate: false,
            }),
          { onWait: io.onWait },
        );
        io.clearWait();
        uri = created.uri;
        out.created++;
      } catch (err) {
        if (err instanceof ImportStoppedError) throw err;
        fail(err, 1 + p.toAdd.length);
        io.log(`  ! list failed: ${(err as Error).message}`);
        continue;
      }
    }
    for (const entry of p.toAdd) {
      const detail = getCachedDetail(entry.tmdbId);
      const value = customListItemRecord(
        uri,
        {
          tmdbId: entry.tmdbId,
          title: entry.title || detail?.title || "",
          imdbId: entry.imdbId,
          posterUrl: detail?.posterUrl,
          backdropUrl: detail?.backdropUrl,
          releaseDate: detail?.releaseDate,
          genres: detail?.genres,
          mainCredit: detail?.mainCredit,
          mainCreditRole: detail?.mainCreditRole,
        },
        entry.listedAt,
      );
      try {
        await io.budget(POINTS.create);
        const listUri = uri;
        await withRateLimit(
          () =>
            writeCreate(agent, p.dest ?? PUBLIC_REPO, {
              repo: did,
              collection: LIST_ITEM_COLLECTION,
              rkey: customItemRkey(rkeyOf(listUri), entry.tmdbId),
              record: value,
              validate: false,
            }),
          { onWait: io.onWait },
        );
        io.clearWait();
        out.written++;
        io.onItem(out.written);
      } catch (err) {
        if (err instanceof ImportStoppedError) throw err;
        fail(err);
        io.log(`  ! list item failed for tv:${entry.tmdbId}: ${(err as Error).message}`);
      }
      await pause(io.pace.writePauseMs);
    }
    io.log(`  list done: ${p.toAdd.length} shows`);
  }
  return out;
}
