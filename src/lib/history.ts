import type { Agent } from "@atproto/api";
import { listWatchPage, type WatchRecord } from "@/lib/atproto/records";
import type { WriteDestination } from "@/lib/atproto/write";
import {
  enrichEpisodeWatches,
  isEpisodeRow,
  type RecentWatch,
} from "@/lib/recentWatches";

// Diary records per /history page (one listRecords request each).
export const HISTORY_PAGE_SIZE = 50;
// Rows are ~112px wide thumbnails; w300 is the smallest 16:9 size TMDB serves
// for stills and backdrops alike.
const ROW_IMAGE_SIZE = "w300";

// One /history row: an episode watch. tvlog is TV only, so a movie log in
// the diary (an earlier import's) never becomes a row (toWatchRecord skips it).
// `hasNote`: the log has a note of the owner's (public, friends-only or
// private; a flag only, never the text): the public one from the record
// here, the other two added by src/lib/historyNotes.ts.
// `favorite`: the episode is one of the owner's favorites (src/lib/historyRatings.ts).
export type HistoryEntry = RecentWatch & { hasNote?: boolean; favorite?: boolean };

export interface HistoryPage {
  entries: HistoryEntry[];
  // Pass back to get the next page; absent at the end of the diary.
  cursor?: string;
  // True when pages come in true watched order across pages (the appview):
  // the client appends them instead of re-sorting what it has loaded.
  ordered?: boolean;
}

// A PDS page holds whatever records come next by rkey, so it may hold no
// TV episodes at all (say, a run of movie logs an earlier import wrote).
// getHistoryPage reads on up to this many pages to find a row to show.
const MAX_EMPTY_PAGES = 10;

/**
 * One page of the account's watch history from the PDS: one diary
 * listRecords request (HISTORY_PAGE_SIZE records, from `cursor`), then TMDB
 * lookups for just the shows/seasons on that page — cached per process. The
 * whole diary is never read. A page with no rows (only records the app
 * skips) reads on to the next, up to MAX_EMPTY_PAGES, so "Load more" never
 * answers with nothing. (The appview's true watched-order page is
 * readers.historyPage; this is its fallback.)
 *
 * Ordering: listRecords pages are in rkey (creation-time) order, so the page
 * is re-sorted by watchedAt here. That fixes order *within* a page; a watch
 * logged late with a backdated time (or an import, whose rkeys track import
 * time) can still sit on a later page than watches it predates or follows —
 * the client merges pages and re-sorts what it has loaded.
 */
export async function getHistoryPage(
  agent: Agent,
  did: string,
  dest: WriteDestination,
  cursor?: string,
): Promise<HistoryPage> {
  let next = cursor;
  for (let read = 1; ; read++) {
    const page = await listWatchPage(agent, did, dest, {
      limit: HISTORY_PAGE_SIZE,
      cursor: next,
    });
    next = page.cursor;
    if (page.watches.some(isEpisodeRow) || !next || read >= MAX_EMPTY_PAGES) {
      return { entries: await historyEntries(page.watches), cursor: next };
    }
  }
}

/**
 * A page's rows from its diary records: episode rows with their TMDB
 * enrichment. `order`:
 *  - "watchedAt" (the PDS path, unchanged): re-sorted newest watchedAt first,
 *    undated ("") last;
 *  - "as-given": records already in true watched order (the appview's
 *    keyset pages) keep that order exactly, ties included.
 */
export async function historyEntries(
  watches: WatchRecord[],
  order: "watchedAt" | "as-given" = "watchedAt",
): Promise<HistoryEntry[]> {
  const noted = new Set(watches.filter((w) => w.note?.trim()).map((w) => w.uri));
  const entries: HistoryEntry[] = (
    await enrichEpisodeWatches(watches.filter(isEpisodeRow), ROW_IMAGE_SIZE)
  ).map((e) => (noted.has(e.uri) ? { ...e, hasNote: true } : e));
  if (order === "as-given") {
    const at = new Map(watches.map((w, i) => [w.uri, i]));
    return entries.sort((a, b) => (at.get(a.uri) ?? 0) - (at.get(b.uri) ?? 0));
  }
  return entries.sort((a, b) =>
    a.watchedAt < b.watchedAt ? 1 : a.watchedAt > b.watchedAt ? -1 : 0,
  );
}
