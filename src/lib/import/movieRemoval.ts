/**
 * Finding and removing the movie records a Trakt import wrote, for an account
 * that imported movies before the import went TV-only (or ran the CLI with
 * --movies) and doesn't want them.
 *
 * What counts as a movie record, and nothing else is ever selected:
 *  - logs: at.stim.tv.log records in the account's diary (wherever routing
 *    puts it: the public repo, or the diary space) with mediaType "movie";
 *  - lists: the account's own social.popfeed.feed.list records whose
 *    listType is "watched_movies" or "movie_watchlist";
 *  - shelf / watchlist items: social.popfeed.feed.listItem records whose
 *    listUri names one of THOSE lists (this account's, by DID) and whose
 *    creativeWorkType is "movie". Items in any other list (a custom list, a
 *    TV list, another account's list) are never selected, whatever they
 *    hold, and a non-movie item in a movie list stays where it is;
 *  - notes: at.stim.tv.note records in the diary space (accounts with
 *    private notes on a public-repo diary) under a selected log's rkey, or
 *    a movie note whose log is already gone (a note left behind by an
 *    earlier removal that stopped part way).
 * A movie list is removed only once nothing at all is left in it (checked
 * against a fresh read just before); `lists` counts only the movie lists
 * that are, or will be, empty.
 *
 * Removal order: logs, their notes (the log goes first, as privateNotes.ts
 * does for one log), shelf items, watchlist items, then the empty lists.
 * Deletes go out in applyWrites batches of at most WRITE_BATCH through
 * src/lib/atproto/write.ts, so each counts against the account's write
 * budget (1 point a delete) and is reported to the write observer (the
 * appview index drops it). Each batch is sized to what the bulk allowance
 * leaves (src/lib/atproto/writeBudget: never into the reserve kept for
 * interactive logging); when nothing is left, or the server refuses, it stops
 * and says what was removed, what remains and when to retry. Every run
 * re-reads the account, so a second run removes what the first left and a
 * run with nothing left removes nothing.
 *
 * Standalone-loadable (relative .ts imports only) so
 * scripts/movie-removal-check.ts can drive it with a fake agent.
 */
import type { Agent } from "@atproto/api";
import {
  PUBLIC_REPO,
  agentHost,
  applyWrites,
  type BatchWrite,
  type WriteDestination,
} from "../atproto/write.ts";
import { RateLimitedError, bulkAllowance } from "../atproto/writeBudget.ts";
import { NOTE_COLLECTION } from "../atproto/privateNotes.ts";
import {
  LIST_COLLECTION,
  LIST_ITEM_COLLECTION,
  WATCH_COLLECTION,
  WRITE_BATCH,
  listAllRecords,
} from "./records.ts";

export const MOVIE_LIST_TYPES = ["watched_movies", "movie_watchlist"] as const;
type MovieListType = (typeof MOVIE_LIST_TYPES)[number];

/** GET /api/import/movies: what removal would take out. */
export interface MovieCounts {
  logs: number;
  shelfItems: number;
  watchlistItems: number;
  lists: number;
}

export interface MovieRemovalCounts extends MovieCounts {
  notes: number;
}

/** A record by rkey (the collection is implied by where it was read). */
export interface KeyedRecord {
  rkey: string;
  value: Record<string, unknown>;
}

export interface MovieSnapshot {
  // Every diary record (at.stim.tv.log) of the account.
  logs: KeyedRecord[];
  // Every social.popfeed.feed.list / listItem in the public repo.
  lists: KeyedRecord[];
  items: KeyedRecord[];
  // The diary space's at.stim.tv.note records; null when there is no notes
  // space to read (whole diary in a space, or no private notes).
  notes: KeyedRecord[] | null;
}

export interface MovieSelection {
  logs: string[];
  notes: string[];
  shelfItems: string[];
  watchlistItems: string[];
  // Movie lists nothing else is in: removed once their items are.
  lists: string[];
}

function isMovieListType(t: unknown): t is MovieListType {
  return (MOVIE_LIST_TYPES as readonly unknown[]).includes(t);
}

/**
 * The list rkey a listItem's listUri names, when it is one of `did`'s own
 * Popfeed lists (at://<did>/social.popfeed.feed.list/<rkey>); null otherwise.
 */
export function ownListRkey(did: string, listUri: unknown): string | null {
  if (typeof listUri !== "string" || !listUri.startsWith("at://")) return null;
  const [authority, collection, rkey, ...rest] = listUri.slice(5).split("/");
  if (authority !== did || collection !== LIST_COLLECTION || !rkey || rest.length) return null;
  return rkey;
}

/** Exactly the records removal takes out (see the header). Pure. */
export function selectMovieRecords(did: string, snap: MovieSnapshot): MovieSelection {
  const movieLists = new Map<string, MovieListType>();
  for (const l of snap.lists) {
    if (isMovieListType(l.value.listType)) movieLists.set(l.rkey, l.value.listType);
  }

  const shelfItems: string[] = [];
  const watchlistItems: string[] = [];
  // Items that stay in each movie list after removal (anything not a movie).
  const staying = new Map<string, number>();
  for (const it of snap.items) {
    const list = ownListRkey(did, it.value.listUri);
    if (list === null) continue;
    const type = movieLists.get(list);
    if (!type) continue;
    if (it.value.creativeWorkType === "movie") {
      (type === "watched_movies" ? shelfItems : watchlistItems).push(it.rkey);
    } else {
      staying.set(list, (staying.get(list) ?? 0) + 1);
    }
  }
  const lists = [...movieLists.keys()].filter((rkey) => !staying.has(rkey));

  const logs = snap.logs.filter((l) => l.value.mediaType === "movie").map((l) => l.rkey);
  const notes: string[] = [];
  if (snap.notes) {
    const movieLogs = new Set(logs);
    const allLogs = new Set(snap.logs.map((l) => l.rkey));
    for (const n of snap.notes) {
      if (movieLogs.has(n.rkey) || (n.value.mediaType === "movie" && !allLogs.has(n.rkey))) {
        notes.push(n.rkey);
      }
    }
  }
  return { logs, notes, shelfItems, watchlistItems, lists };
}

export function countSelection(sel: MovieSelection): MovieRemovalCounts {
  return {
    logs: sel.logs.length,
    shelfItems: sel.shelfItems.length,
    watchlistItems: sel.watchlistItems.length,
    lists: sel.lists.length,
    notes: sel.notes.length,
  };
}

function rkeyOf(uri: string): string {
  return uri.split("/").pop() ?? "";
}

async function readKeyed(
  agent: Agent,
  did: string,
  collection: string,
  dest: WriteDestination,
): Promise<KeyedRecord[]> {
  const records = await listAllRecords(agent, did, collection, dest);
  return records.map((r) => ({ rkey: rkeyOf(r.uri), value: r.value }));
}

export interface ReadOptions {
  // The diary's destination (resolveRouting's routing.diary).
  diary: WriteDestination;
  // The diary space holding private notes, for a public-repo diary; null to
  // leave notes out.
  notesSpace: string | null;
}

/** The account's records removal looks at, read from the PDS. */
export async function readMovieSnapshot(
  agent: Agent,
  did: string,
  opts: ReadOptions,
): Promise<MovieSnapshot> {
  const [logs, lists, items] = await Promise.all([
    readKeyed(agent, did, WATCH_COLLECTION, opts.diary),
    readKeyed(agent, did, LIST_COLLECTION, PUBLIC_REPO),
    readKeyed(agent, did, LIST_ITEM_COLLECTION, PUBLIC_REPO),
  ]);
  let notes: KeyedRecord[] | null = null;
  if (opts.notesSpace && opts.diary.kind === "publicRepo") {
    try {
      notes = await readKeyed(agent, did, NOTE_COLLECTION, { kind: "space", spaceUri: opts.notesSpace });
    } catch (err) {
      // Notes are never shown without their log; a note left behind here is
      // picked up by a later run (a movie note with no log).
      const e = err as { status?: number; error?: string; name?: string };
      console.error("[movieRemoval] private notes unreadable; leaving them", {
        status: e?.status,
        error: e?.error ?? e?.name,
      });
      notes = null;
    }
  }
  return { logs, lists, items, notes };
}

// --- one at a time ---------------------------------------------------------------

// Accounts whose movie records are being removed right now: one removal per
// account, none while its import runs, and no import while it runs
// (src/app/api/import/route.ts asks isRemovingMovies). In memory, on
// globalThis like the import-job registry (src/lib/import/job.ts).
const removing: Set<string> = ((globalThis as unknown as { __tvlogMovieRemovals?: Set<string> })
  .__tvlogMovieRemovals ??= new Set<string>());

export const REMOVAL_DURING_IMPORT =
  "An import is running for this account. Remove movies once it finishes.";
export const REMOVAL_RUNNING = "Movies are already being removed.";

export function isRemovingMovies(did: string): boolean {
  return removing.has(did);
}

/**
 * Claims the account's removal slot: null when claimed (release it with
 * releaseMovieRemoval), else why not (answered as a 409).
 */
export function claimMovieRemoval(did: string, importActive: boolean): string | null {
  if (importActive) return REMOVAL_DURING_IMPORT;
  if (removing.has(did)) return REMOVAL_RUNNING;
  removing.add(did);
  return null;
}

export function releaseMovieRemoval(did: string): void {
  removing.delete(did);
}

// --- removal ---------------------------------------------------------------------

export interface RemovalOptions extends ReadOptions {
  // Called after each batch, per deleted record (write-through to the
  // in-memory indexes the write observer doesn't reach).
  onLogDeleted?: (rkey: string) => void;
  onNoteDeleted?: (rkey: string) => void;
  onListItemsDeleted?: () => void;
}

export interface RemovalResult {
  removed: MovieRemovalCounts;
  remaining: MovieRemovalCounts;
  // Why it stopped short (a rate limit, or another failure), or null when
  // everything selected is gone.
  stopped: { error: unknown } | null;
}

const ZERO: MovieRemovalCounts = { logs: 0, shelfItems: 0, watchlistItems: 0, lists: 0, notes: 0 };

/**
 * Deletes `rkeys` of one collection in `dest`, in batches the bulk allowance
 * covers; `onBatch` after each. Throws RateLimitedError (with when to retry)
 * when the allowance is spent, or whatever the write threw.
 */
async function deleteAll(
  agent: Agent,
  did: string,
  dest: WriteDestination,
  collection: string,
  rkeys: string[],
  onBatch: (done: string[]) => void,
): Promise<void> {
  const host = agentHost(agent);
  for (let i = 0; i < rkeys.length; ) {
    const allowance = bulkAllowance(did, host);
    const n = Math.min(WRITE_BATCH, rkeys.length - i, Math.floor(allowance.points));
    if (n < 1) throw new RateLimitedError(allowance.until);
    const batch = rkeys.slice(i, i + n);
    const writes: BatchWrite[] = batch.map((rkey) => ({ op: "delete", collection, rkey }));
    await applyWrites(agent, dest, { repo: did, writes });
    i += batch.length;
    onBatch(batch);
  }
}

/** Removes the account's movie records (see the header). Never throws for a write failure: `stopped`. */
export async function removeMovieRecords(
  agent: Agent,
  did: string,
  opts: RemovalOptions,
): Promise<RemovalResult> {
  const snap = await readMovieSnapshot(agent, did, opts);
  const sel = selectMovieRecords(did, snap);
  const total = countSelection(sel);
  const removed: MovieRemovalCounts = { ...ZERO };
  const remaining = (): MovieRemovalCounts => ({
    logs: total.logs - removed.logs,
    shelfItems: total.shelfItems - removed.shelfItems,
    watchlistItems: total.watchlistItems - removed.watchlistItems,
    lists: total.lists - removed.lists,
    notes: total.notes - removed.notes,
  });

  try {
    await deleteAll(agent, did, opts.diary, WATCH_COLLECTION, sel.logs, (done) => {
      removed.logs += done.length;
      for (const rkey of done) opts.onLogDeleted?.(rkey);
    });
    if (sel.notes.length > 0 && opts.notesSpace) {
      await deleteAll(agent, did, { kind: "space", spaceUri: opts.notesSpace }, NOTE_COLLECTION, sel.notes, (done) => {
        removed.notes += done.length;
        for (const rkey of done) opts.onNoteDeleted?.(rkey);
      });
    }
    await deleteAll(agent, did, PUBLIC_REPO, LIST_ITEM_COLLECTION, sel.shelfItems, (done) => {
      removed.shelfItems += done.length;
      opts.onListItemsDeleted?.();
    });
    await deleteAll(agent, did, PUBLIC_REPO, LIST_ITEM_COLLECTION, sel.watchlistItems, (done) => {
      removed.watchlistItems += done.length;
      opts.onListItemsDeleted?.();
    });
    if (sel.lists.length > 0) {
      // Empty now? Ask the PDS again rather than trust the first read: an item
      // added since (from Popfeed, say) keeps its list.
      const items = await readKeyed(agent, did, LIST_ITEM_COLLECTION, PUBLIC_REPO);
      const inUse = new Set<string>();
      for (const it of items) {
        const list = ownListRkey(did, it.value.listUri);
        if (list !== null) inUse.add(list);
      }
      const empty = sel.lists.filter((rkey) => !inUse.has(rkey));
      // A list that gained an item is no longer one removal takes out.
      total.lists = empty.length;
      await deleteAll(agent, did, PUBLIC_REPO, LIST_COLLECTION, empty, (done) => {
        removed.lists += done.length;
      });
    }
  } catch (error) {
    return { removed, remaining: remaining(), stopped: { error } };
  }
  return { removed, remaining: remaining(), stopped: null };
}
