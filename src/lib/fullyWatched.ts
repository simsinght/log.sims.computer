/**
 * Server side of "fully watched" (src/lib/showLog.ts fullyWatched): whether
 * the account has logged every aired regular episode of a show, from its
 * shelf item's episodes and TMDB's season details (the catch-up's reads, so
 * usually cached). A cheap test first (mayBeFullyWatched) skips the season
 * reads for a show plainly not finished. Never throws: unknown is false
 * (the sheet then keeps its date rows).
 */
import { getSeasonEpisodes, type ShowDetail } from "@/lib/tmdb";
import { airedSeasonNumbers, fullyWatched, mayBeFullyWatched, type SeasonEpisodes } from "@/lib/showLog";
import { errName } from "@/lib/errors";

export function watchedKeys(watched: readonly { seasonNumber: number; episodeNumber: number }[]): Set<string> {
  return new Set(watched.map((w) => `${w.seasonNumber}-${w.episodeNumber}`));
}

export async function showFullyWatched(
  show: ShowDetail,
  watched: readonly { seasonNumber: number; episodeNumber: number }[],
  today: string,
): Promise<boolean> {
  const keys = watchedKeys(watched);
  if (!mayBeFullyWatched(show, keys)) return false;
  try {
    const seasons: SeasonEpisodes[] = [];
    for (const s of airedSeasonNumbers(show)) {
      const eps = await getSeasonEpisodes(show.tmdbId, s);
      seasons.push({ season: s, episodes: eps.map((e) => ({ episodeNumber: e.episodeNumber, airDate: e.airDate, tmdbId: e.tmdbId })) });
    }
    return fullyWatched(seasons, keys, today);
  } catch (err) {
    console.error("[show] fully-watched check failed; offering dates", { error: errName(err) });
    return false;
  }
}

export function seasonFullyWatched(
  season: number,
  episodes: readonly { episodeNumber: number; airDate: string | null }[] | null,
  watched: readonly { seasonNumber: number; episodeNumber: number }[],
  today: string,
): boolean {
  if (!episodes) return false;
  return fullyWatched(
    [{ season, episodes: episodes.map((e) => ({ episodeNumber: e.episodeNumber, airDate: e.airDate, tmdbId: null })) }],
    watchedKeys(watched),
    today,
  );
}
