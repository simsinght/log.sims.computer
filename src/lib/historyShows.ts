import type { EpisodeWatch } from "@/lib/watchIndex";
import { mapLimit, TMDB_CONCURRENCY } from "@/lib/recentWatches";
import { historySeasonEpisodes } from "@/lib/historyLookups";
import { showStats, type ShowStats, type StatWatch } from "@/lib/showStats";
import type { WatchPrecision } from "@/lib/watchDate";
import {
  cachedSeasonRuntime,
  getShowDetail,
  tmdbImageUrl,
  type ShowDetail,
} from "@/lib/tmdb";

// Shows per /history Shows page: one cached TMDB show detail each.
export const SHOWS_PAGE_SIZE = 30;
// Rows show a ~44px-wide 2:3 poster; w185 covers 3x.
export const POSTER_SIZE = "w185";
// Season listings fetched at once while building a page (each is one cached
// TMDB request, on disk after the first time).
const SEASON_CONCURRENCY = 6;

export interface HistoryShow {
  tmdbId: number;
  title: string;
  posterUrl: string | null;
  // Your rating of the show (1-10), when it has one (src/lib/historyRatings.ts).
  rating?: number;
  // One of your favorites (the show).
  favorite?: boolean;
  // Newest watch of any of its episodes (ISO); "" when none has a time.
  lastWatchedAt: string;
  // Its precision when that watch is coarse (src/lib/watchDate.ts).
  lastWatchedPrecision?: WatchPrecision;
  stats: ShowStats;
  // One of your episode logs of it has a note (src/lib/historyNotes.ts).
  hasNote?: boolean;
}

export interface HistoryShowsPage {
  shows: HistoryShow[];
  // Pass back for the next page; absent at the end.
  cursor?: string;
}

interface Group {
  tmdbId: number;
  last: number; // ms, -Infinity when no watch has a time
  lastIso: string;
  lastPrecision?: WatchPrecision;
  watches: StatWatch[];
}

// Newest first; ties (and undated shows) by id, so the order is total and a
// cursor can name a position in it.
function before(a: { last: number; tmdbId: number }, b: { last: number; tmdbId: number }) {
  return a.last !== b.last ? a.last > b.last : a.tmdbId < b.tmdbId;
}

export function encodeShowsCursor(g: { last: number; tmdbId: number }): string {
  return `${Number.isFinite(g.last) ? g.last : "-"}_${g.tmdbId}`;
}

export function decodeShowsCursor(c: string): { last: number; tmdbId: number } | null {
  const m = /^(-|\d{1,15})_(\d{1,10})$/.exec(c);
  if (!m) return null;
  return { last: m[1] === "-" ? -Infinity : Number(m[1]), tmdbId: Number(m[2]) };
}

export function isValidShowsCursor(c: string): boolean {
  return decodeShowsCursor(c) !== null;
}

/**
 * One page of the Shows view: every show in the watch index, newest watch
 * first, from `cursor`; then ONE cached TMDB show detail per show on the page
 * (title, poster, aired counts, show-wide runtime). Season runtimes are used
 * only when that season listing is already cached — never fetched. No PDS
 * request beyond what building the index costs.
 */
export async function getHistoryShowsPage(
  watches: readonly EpisodeWatch[],
  cursor?: string,
): Promise<HistoryShowsPage> {
  const groups = new Map<string, Group>();
  for (const w of watches) {
    const id = Number(w.tmdbId);
    if (!Number.isInteger(id) || id <= 0) continue;
    let g = groups.get(w.tmdbId);
    if (!g) {
      g = { tmdbId: id, last: -Infinity, lastIso: "", watches: [] };
      groups.set(w.tmdbId, g);
    }
    g.watches.push(w);
    const t = Date.parse(w.watchedAt);
    if (!Number.isNaN(t) && t > g.last) {
      g.last = t;
      g.lastIso = w.watchedAt;
      g.lastPrecision = w.watchedAtPrecision;
    }
  }
  const ordered = [...groups.values()].sort((a, b) =>
    before(a, b) ? -1 : before(b, a) ? 1 : 0,
  );
  const after = cursor ? decodeShowsCursor(cursor) : null;
  const start = after ? ordered.findIndex((g) => before(after, g)) : 0;
  const slice = start < 0 ? [] : ordered.slice(start, start + SHOWS_PAGE_SIZE);
  const more = start >= 0 && start + SHOWS_PAGE_SIZE < ordered.length;

  return {
    shows: await enrichShowGroups(slice),
    ...(more ? { cursor: encodeShowsCursor(slice[slice.length - 1]) } : {}),
  };
}

/**
 * What a page's rows need from TMDB beyond the show details: for each
 * (show, season) watched, that season's listing (air dates and runtimes),
 * through the TMDB cache, SEASON_CONCURRENCY at a time — fetched `shared`
 * and process-capped (src/lib/historyLookups.ts), so a guest's allowance
 * isn't spent on them. A failed listing is just unknown: no runtime from
 * it, and no "as it aired" judgement.
 */
export async function seasonListings(
  pairs: { tmdbId: number; season: number }[],
): Promise<Map<string, Record<number, string | null>>> {
  const out = new Map<string, Record<number, string | null>>();
  await mapLimit(pairs, SEASON_CONCURRENCY, async ({ tmdbId, season }) => {
    const eps = await historySeasonEpisodes(tmdbId, season).catch(() => null);
    if (eps) out.set(`${tmdbId}:${season}`, Object.fromEntries(eps.map((e) => [e.episodeNumber, e.airDate])));
  });
  return out;
}

/** showStats' TMDB inputs for one show, limited to `seasons` when given. */
export function statInfo(
  tmdbId: number,
  detail: ShowDetail | null,
  watchedSeasons: Iterable<number>,
  airs: Map<string, Record<number, string | null>>,
  only?: number,
) {
  const runtimeBySeason: Record<number, number | null | undefined> = {};
  const airDatesBySeason: Record<number, Record<number, string | null> | undefined> = {};
  for (const s of watchedSeasons) {
    runtimeBySeason[s] = cachedSeasonRuntime(tmdbId, s);
    airDatesBySeason[s] = airs.get(`${tmdbId}:${s}`);
  }
  const seasons = detail?.seasons ?? [];
  return {
    seasons: only === undefined ? seasons : seasons.filter((x) => x.seasonNumber === only),
    lastAired: detail?.lastAired ?? null,
    runtimeBySeason,
    airDatesBySeason,
    runtime: detail?.episodeRunTime ?? null,
  };
}

/**
 * The rows for one page of shows, in the given order: ONE cached TMDB show
 * detail per show plus one cached season listing per watched season (for
 * runtimes and air dates), and its stats over the show's episode watches
 * (any subset that keeps each episode's first watch gives the same stats).
 * Shared by the watch-index path above and the appview's
 * (readers.historyShowsPage).
 */
export async function enrichShowGroups(
  slice: { tmdbId: number; lastIso: string; lastPrecision?: WatchPrecision; watches: StatWatch[] }[],
): Promise<HistoryShow[]> {
  const pairs = slice.flatMap((g) =>
    [...new Set(g.watches.map((w) => w.season))].map((season) => ({ tmdbId: g.tmdbId, season })),
  );
  const [airs, details] = await Promise.all([
    seasonListings(pairs),
    mapLimit(slice, TMDB_CONCURRENCY, (g) => getShowDetail(g.tmdbId).catch(() => null)),
  ]);
  return slice.map((g, i) => {
    const detail = details[i];
    return {
      tmdbId: g.tmdbId,
      title: detail?.title || `TV #${g.tmdbId}`,
      posterUrl: tmdbImageUrl(detail?.posterPath, POSTER_SIZE),
      lastWatchedAt: g.lastIso,
      ...(g.lastPrecision ? { lastWatchedPrecision: g.lastPrecision } : {}),
      stats: showStats(
        g.watches,
        statInfo(g.tmdbId, detail, new Set(g.watches.map((w) => w.season)), airs),
      ),
    };
  });
}
