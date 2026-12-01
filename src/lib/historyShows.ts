import type { EpisodeWatch } from "@/lib/watchIndex";
import { mapLimit, TMDB_CONCURRENCY } from "@/lib/recentWatches";
import { showStats, type ShowStats, type StatWatch } from "@/lib/showStats";
import { cachedSeasonRuntime, getShowDetail, tmdbImageUrl } from "@/lib/tmdb";

// Shows per /history Shows page: one cached TMDB show detail each.
export const SHOWS_PAGE_SIZE = 30;
// Rows show a ~44px-wide 2:3 poster; w185 covers 3x.
const POSTER_SIZE = "w185";

export interface HistoryShow {
  tmdbId: number;
  title: string;
  posterUrl: string | null;
  // Newest watch of any of its episodes (ISO); "" when none has a time.
  lastWatchedAt: string;
  stats: ShowStats;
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
 * The rows for one page of shows, in the given order: ONE cached TMDB show
 * detail per show, and its stats over the show's episode watches (any subset
 * that keeps each episode's first watch gives the same stats). Shared by the
 * watch-index path above and the appview's (readers.historyShowsPage).
 */
export async function enrichShowGroups(
  slice: { tmdbId: number; lastIso: string; watches: StatWatch[] }[],
): Promise<HistoryShow[]> {
  return mapLimit(slice, TMDB_CONCURRENCY, async (g) => {
    const detail = await getShowDetail(g.tmdbId).catch(() => null);
    const runtimeBySeason: Record<number, number | null | undefined> = {};
    for (const s of new Set(g.watches.map((w) => w.season))) {
      runtimeBySeason[s] = cachedSeasonRuntime(g.tmdbId, s);
    }
    return {
      tmdbId: g.tmdbId,
      title: detail?.title || `TV #${g.tmdbId}`,
      posterUrl: tmdbImageUrl(detail?.posterPath, POSTER_SIZE),
      lastWatchedAt: g.lastIso,
      stats: showStats(g.watches, {
        seasons: detail?.seasons ?? [],
        lastAired: detail?.lastAired ?? null,
        runtimeBySeason,
        runtime: detail?.episodeRunTime ?? null,
      }),
    };
  });
}
