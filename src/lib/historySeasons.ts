import type { EpisodeWatch } from "@/lib/watchIndex";
import { mapLimit, TMDB_CONCURRENCY } from "@/lib/recentWatches";
import { showStats, type ShowStats, type StatWatch } from "@/lib/showStats";
import type { WatchPrecision } from "@/lib/watchDate";
import { getShowDetail, tmdbImageUrl } from "@/lib/tmdb";
import { POSTER_SIZE, seasonListings, statInfo } from "@/lib/historyShows";

// Seasons per /history Seasons page.
export const SEASONS_PAGE_SIZE = 30;

export interface HistorySeason {
  tmdbId: number;
  season: number;
  title: string;
  // "Season 2", "Specials", or TMDB's own season name.
  seasonName: string;
  // The season's poster, else the show's.
  posterUrl: string | null;
  // Your rating of the season (1-10), when it has one (src/lib/historyRatings.ts).
  rating?: number;
  // One of your favorites itself (the season, not its show).
  favorite?: boolean;
  // Newest watch of any of the season's episodes (ISO); "" when none has a time.
  lastWatchedAt: string;
  // Its precision when that watch is coarse (src/lib/watchDate.ts).
  lastWatchedPrecision?: WatchPrecision;
  // That season alone: its count of its aired episodes, pace, binge level,
  // "as it aired", date range.
  stats: ShowStats;
  // One of your episode logs in it has a note (src/lib/historyNotes.ts).
  hasNote?: boolean;
}

export interface HistorySeasonsPage {
  seasons: HistorySeason[];
  // Pass back for the next page; absent at the end.
  cursor?: string;
}

export interface SeasonKey {
  last: number; // ms, -Infinity when no watch has a time
  tmdbId: number;
  season: number;
}

// Newest first; ties (and undated seasons) by show id, then season, so the
// order is total and a cursor can name a position in it.
function before(a: SeasonKey, b: SeasonKey): boolean {
  if (a.last !== b.last) return a.last > b.last;
  if (a.tmdbId !== b.tmdbId) return a.tmdbId < b.tmdbId;
  return a.season < b.season;
}

export function encodeSeasonsCursor(k: SeasonKey): string {
  return `${Number.isFinite(k.last) ? k.last : "-"}_${k.tmdbId}_${k.season}`;
}

export function decodeSeasonsCursor(c: string): SeasonKey | null {
  const m = /^(-|\d{1,15})_(\d{1,10})_(\d{1,4})$/.exec(c);
  if (!m) return null;
  return { last: m[1] === "-" ? -Infinity : Number(m[1]), tmdbId: Number(m[2]), season: Number(m[3]) };
}

export function isValidSeasonsCursor(c: string): boolean {
  return decodeSeasonsCursor(c) !== null;
}

/**
 * One page of the Seasons view from the watch index (the PDS path): one row
 * per (show, season) with episode watches, newest watch first, from `cursor`.
 */
export async function getHistorySeasonsPage(
  watches: readonly EpisodeWatch[],
  cursor?: string,
): Promise<HistorySeasonsPage> {
  const groups = new Map<string, SeasonKey & { lastIso: string; lastPrecision?: WatchPrecision; watches: StatWatch[] }>();
  for (const w of watches) {
    const id = Number(w.tmdbId);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(w.season) || w.season < 0) continue;
    const key = `${id}:${w.season}`;
    let g = groups.get(key);
    if (!g) {
      g = { tmdbId: id, season: w.season, last: -Infinity, lastIso: "", watches: [] };
      groups.set(key, g);
    }
    g.watches.push(w);
    const t = Date.parse(w.watchedAt);
    if (!Number.isNaN(t) && t > g.last) {
      g.last = t;
      g.lastIso = w.watchedAt;
      g.lastPrecision = w.watchedAtPrecision;
    }
  }
  const ordered = [...groups.values()].sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
  const after = cursor ? decodeSeasonsCursor(cursor) : null;
  const start = after ? ordered.findIndex((g) => before(after, g)) : 0;
  const slice = start < 0 ? [] : ordered.slice(start, start + SEASONS_PAGE_SIZE);
  const more = start >= 0 && start + SEASONS_PAGE_SIZE < ordered.length;
  return {
    seasons: await enrichSeasonGroups(slice),
    ...(more ? { cursor: encodeSeasonsCursor(slice[slice.length - 1]) } : {}),
  };
}

/**
 * The rows for one page of seasons, in the given order: one cached TMDB show
 * detail per distinct show and one cached season listing per row, and each
 * season's stats over its own episode watches. Shared by the watch-index
 * path above and the appview's (readers.historySeasonsPage).
 */
export async function enrichSeasonGroups(
  slice: { tmdbId: number; season: number; lastIso: string; lastPrecision?: WatchPrecision; watches: StatWatch[] }[],
): Promise<HistorySeason[]> {
  const ids = [...new Set(slice.map((g) => g.tmdbId))];
  const [airs, details] = await Promise.all([
    seasonListings(slice.map((g) => ({ tmdbId: g.tmdbId, season: g.season }))),
    mapLimit(ids, TMDB_CONCURRENCY, (id) => getShowDetail(id).catch(() => null)),
  ]);
  const detailOf = new Map(ids.map((id, i) => [id, details[i]]));
  return slice.map((g) => {
    const detail = detailOf.get(g.tmdbId) ?? null;
    const summary = detail?.seasons.find((x) => x.seasonNumber === g.season);
    return {
      tmdbId: g.tmdbId,
      season: g.season,
      title: detail?.title || `TV #${g.tmdbId}`,
      seasonName: g.season === 0 ? "Specials" : summary?.name || `Season ${g.season}`,
      posterUrl:
        tmdbImageUrl(summary?.posterPath, POSTER_SIZE) ??
        tmdbImageUrl(detail?.posterPath, POSTER_SIZE),
      lastWatchedAt: g.lastIso,
      ...(g.lastPrecision ? { lastWatchedPrecision: g.lastPrecision } : {}),
      stats: showStats(g.watches, statInfo(g.tmdbId, detail, [g.season], airs, g.season)),
    };
  });
}
