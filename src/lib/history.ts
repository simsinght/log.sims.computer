import type { Agent } from "@atproto/api";
import { listWatchPage, type WatchRecord } from "@/lib/atproto/records";
import type { WriteDestination } from "@/lib/atproto/write";
import {
  enrichEpisodeWatches,
  isEpisodeWatch,
  type RecentWatch,
} from "@/lib/recentWatches";
import { getWorkDetail } from "@/lib/tmdb";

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
      watchedAt: string;
      posterUrl: string | null;
    };

export interface HistoryPage {
  entries: HistoryEntry[];
  // Pass back to get the next page; absent at the end of the diary.
  cursor?: string;
}

function isMovieWatch(w: WatchRecord): boolean {
  const id = Number(w.tmdbId);
  return (
    w.mediaType === "movie" && Boolean(w.watchedAt) && Number.isInteger(id) && id > 0
  );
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
        posterUrl: detail?.posterUrl("w185") ?? null,
      };
    }),
  );
}

/**
 * One page of the account's watch history: ONE diary listRecords request
 * (HISTORY_PAGE_SIZE records, from `cursor`), then TMDB lookups for just the
 * shows/seasons (and any movies) on that page — cached per process. The whole
 * diary is never read.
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
  const [episodes, movies] = await Promise.all([
    enrichEpisodeWatches(page.watches.filter(isEpisodeWatch), ROW_IMAGE_SIZE),
    enrichMovies(page.watches.filter(isMovieWatch)),
  ]);
  const entries: HistoryEntry[] = [
    ...episodes.map((e) => ({ kind: "episode" as const, ...e })),
    ...movies,
  ].sort((a, b) => (a.watchedAt < b.watchedAt ? 1 : a.watchedAt > b.watchedAt ? -1 : 0));
  return { entries, cursor: page.cursor };
}
