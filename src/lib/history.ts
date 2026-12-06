import type { Agent } from "@atproto/api";
import { listWatchPage, type WatchRecord } from "@/lib/atproto/records";
import type { WriteDestination } from "@/lib/atproto/write";
import {
  enrichEpisodeWatches,
  isEpisodeRow,
  type RecentWatch,
} from "@/lib/recentWatches";
import { getWorkDetail } from "@/lib/tmdb";
import type { WatchPrecision } from "@/lib/watchDate";

// Diary records per /history page (one listRecords request each).
export const HISTORY_PAGE_SIZE = 50;
// Rows are ~112px wide thumbnails; w300 is the smallest 16:9 size TMDB serves
// for stills and backdrops alike.
const ROW_IMAGE_SIZE = "w300";

export type HistoryEntry =
  | ({ kind: "episode" } & RecentWatch)
  | {
      kind: "movie";
      uri: string;
      tmdbId: number;
      title: string;
      year: string | null;
      // "" when the log has no date ("Date unknown").
      watchedAt: string;
      watchedAtPrecision?: WatchPrecision;
      posterUrl: string | null;
    };

export interface HistoryPage {
  entries: HistoryEntry[];
  // Pass back to get the next page; absent at the end of the diary.
  cursor?: string;
  // True when pages come in true watched order across pages (the appview):
  // the client appends them instead of re-sorting what it has loaded.
  ordered?: boolean;
}

// Dated or not: an undated log ("" watchedAt) is a row too, sorted last.
function isMovieWatch(w: WatchRecord): boolean {
  const id = Number(w.tmdbId);
  return w.mediaType === "movie" && Number.isInteger(id) && id > 0;
}

async function enrichMovies(watches: WatchRecord[]): Promise<HistoryEntry[]> {
  return Promise.all(
    watches.map(async (w) => {
      const tmdbId = Number(w.tmdbId);
      const detail = await getWorkDetail("movie", tmdbId).catch(() => null);
      return {
        kind: "movie" as const,
        uri: w.uri,
        tmdbId,
        title: detail?.title ?? `Movie #${tmdbId}`,
        year: detail?.releaseDate?.slice(0, 4) ?? null,
        watchedAt: w.watchedAt,
        ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
        posterUrl: detail?.posterUrl("w185") ?? null,
      };
    }),
  );
}

/**
 * One page of the account's watch history from the PDS: ONE diary
 * listRecords request (HISTORY_PAGE_SIZE records, from `cursor`), then TMDB
 * lookups for just the shows/seasons (and any movies) on that page — cached
 * per process. The whole diary is never read. (The appview's true
 * watched-order page is readers.historyPage; this is its fallback.)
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
  const page = await listWatchPage(agent, did, dest, {
    limit: HISTORY_PAGE_SIZE,
    cursor,
  });
  return { entries: await historyEntries(page.watches), cursor: page.cursor };
}

/**
 * A page's rows from its diary records: episode and movie rows with their
 * TMDB enrichment. `order`:
 *  - "watchedAt" (the PDS path, unchanged): re-sorted newest watchedAt first,
 *    undated ("") last;
 *  - "as-given": records already in true watched order (the appview's
 *    keyset pages) keep that order exactly, ties included.
 */
export async function historyEntries(
  watches: WatchRecord[],
  order: "watchedAt" | "as-given" = "watchedAt",
): Promise<HistoryEntry[]> {
  const [episodes, movies] = await Promise.all([
    enrichEpisodeWatches(watches.filter(isEpisodeRow), ROW_IMAGE_SIZE),
    enrichMovies(watches.filter(isMovieWatch)),
  ]);
  const entries: HistoryEntry[] = [
    ...episodes.map((e) => ({ kind: "episode" as const, ...e })),
    ...movies,
  ];
  if (order === "as-given") {
    const at = new Map(watches.map((w, i) => [w.uri, i]));
    return entries.sort((a, b) => (at.get(a.uri) ?? 0) - (at.get(b.uri) ?? 0));
  }
  return entries.sort((a, b) =>
    a.watchedAt < b.watchedAt ? 1 : a.watchedAt > b.watchedAt ? -1 : 0,
  );
}
