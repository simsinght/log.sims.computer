/**
 * TMDB lookups /history makes for the account's WHOLE history (search's
 * episode titles, the binge filter's levels) and for the Shows/Seasons
 * pages' season listings: fetched `shared` (src/lib/tmdbCache), so they
 * never spend or are refused by a guest's per-minute lookup allowance — the
 * viewer didn't ask for each one, and a cold history needs hundreds (one
 * show detail per show, one listing per watched season). Same cache entries
 * and TTLs as every other caller.
 *
 * Bounded: they are only ever for shows and seasons the account has logged,
 * and at most MAX_IN_FLIGHT of them run at once across the whole process (a
 * queue, not a refusal), however many requests or accounts ask together.
 */
import {
  getSeasonEpisodesShared,
  getShowDetailShared,
  type ShowDetail,
  type TmdbEpisode,
} from "@/lib/tmdb";

export const MAX_IN_FLIGHT = 8;

let inFlight = 0;
const waiting: (() => void)[] = [];

async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise<void>((go) => waiting.push(go));
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
    waiting.shift()?.();
  }
}

/** A show's TMDB detail for a whole-history pass (shared, process-capped). */
export function historyShowDetail(id: number): Promise<ShowDetail> {
  return limited(() => getShowDetailShared(id));
}

/** A season listing for a whole-history pass or a Shows/Seasons page (shared, process-capped). */
export function historySeasonEpisodes(showId: number, season: number): Promise<TmdbEpisode[]> {
  return limited(() => getSeasonEpisodesShared(showId, season));
}
