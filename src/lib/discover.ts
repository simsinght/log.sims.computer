/**
 * The home's Discover row: TMDB's weekly trending TV (GET /trending/tv/week,
 * one cached list shared by every viewer; see getTrendingTv in ./tmdb.ts),
 * minus what this viewer already has.
 *
 * Pure, erasable TS with no imports, so scripts/discover-check.ts loads it
 * under Node's strip-types.
 */

export interface TrendingShow {
  tmdbId: number;
  title: string;
  year: string | null;
  posterUrl: string;
}

// Discover posters are 82 CSS px wide (246 device px on a 3x phone): w342.
const POSTER_BASE = "https://image.tmdb.org/t/p/w342";

/** At most this many posters in the row, after filtering. */
export const DISCOVER_MAX = 12;

/**
 * How long the home waits for the trending list (from the start of the
 * request, alongside its other reads) before rendering without the row. A
 * cached list answers at once; a cold fetch that misses this keeps going in
 * the background and fills the cache for the next visit.
 */
export const DISCOVER_WAIT_MS = 1500;

interface TrendingRaw {
  id?: unknown;
  media_type?: unknown;
  name?: unknown;
  first_air_date?: unknown;
  poster_path?: unknown;
  adult?: unknown;
}

/**
 * TMDB's trending response → shows. TV only (tvlog never surfaces movies; the
 * tv endpoint should return nothing else, but a media_type other than "tv"
 * is dropped), and only entries with a poster and a name.
 */
export function deriveTrendingTv(raw: unknown): TrendingShow[] {
  const results = (raw as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  const out: TrendingShow[] = [];
  const seen = new Set<number>();
  for (const r of results as TrendingRaw[]) {
    if (!r || typeof r !== "object") continue;
    if (r.media_type !== undefined && r.media_type !== "tv") continue;
    if (r.adult === true) continue;
    const id = r.id;
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    const title = typeof r.name === "string" ? r.name.trim() : "";
    const poster = typeof r.poster_path === "string" && r.poster_path.startsWith("/") ? r.poster_path : null;
    if (!title || !poster) continue;
    const date = typeof r.first_air_date === "string" ? r.first_air_date.slice(0, 4) : "";
    seen.add(id);
    out.push({
      tmdbId: id,
      title,
      year: /^\d{4}$/.test(date) ? date : null,
      posterUrl: `${POSTER_BASE}${poster}`,
    });
  }
  return out;
}

/**
 * This viewer's row: trending shows not on any of their shelves and never
 * logged (`known`), in trending order, at most `max`. However few remain,
 * they are shown; none means no row.
 */
export function pickDiscover(
  trending: TrendingShow[],
  known: Iterable<number>,
  max: number = DISCOVER_MAX,
): TrendingShow[] {
  const skip = new Set(known);
  const out: TrendingShow[] = [];
  for (const s of trending) {
    if (out.length >= max) break;
    if (!skip.has(s.tmdbId)) out.push(s);
  }
  return out;
}

/**
 * The trending list, or [] if it fails or isn't there within `ms`. Never
 * rejects: the row is optional and must not break or hold up the page. The
 * underlying fetch is left running (its result lands in the cache).
 */
export function trendingWithin(
  list: Promise<TrendingShow[]>,
  ms: number = DISCOVER_WAIT_MS,
  onError?: (err: unknown) => void,
): Promise<TrendingShow[]> {
  const settled = list.catch((err: unknown) => {
    onError?.(err);
    return [] as TrendingShow[];
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<TrendingShow[]>((resolve) => {
    timer = setTimeout(() => resolve([]), ms);
  });
  return Promise.race([settled, timeout]).finally(() => clearTimeout(timer));
}
