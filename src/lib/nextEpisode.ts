/**
 * The "next episode" rule for a show in progress, as a pure function: no
 * network, no TMDB/atproto imports, so scripts/next-episode-check.mjs can load
 * this exact file under Node's native type-stripping and exercise it offline.
 *
 * Rule: take every aired, non-special (season >= 1) episode in (season,
 * episode) order. Find the earliest watched episode; the next episode is the
 * first unwatched one after it. Gaps after where the viewer started are filled
 * before moving past them (watched S1E1 + S1E6 -> S1E2), while seasons before
 * where they started are never suggested (watched S3E1 + S3E2 -> S3E3, not
 * S1E1). When nothing after the earliest watched episode is left unwatched, the
 * show is caught up (null).
 */
import { aired } from "./showLog.ts";

export interface EpisodeRef {
  seasonNumber: number;
  episodeNumber: number;
}

export interface NextEpisode {
  seasonNumber: number;
  episodeNumber: number;
  name: string;
  airDate: string | null;
}

export interface SeasonEpisodeList {
  seasonNumber: number;
  episodes: { episodeNumber: number; name: string; airDate: string | null }[];
}

// An episode has aired once its YYYY-MM-DD air date is on or before today. A
// missing air date counts as not aired.
function compare(a: EpisodeRef, b: EpisodeRef): number {
  return a.seasonNumber !== b.seasonNumber
    ? a.seasonNumber - b.seasonNumber
    : a.episodeNumber - b.episodeNumber;
}

// The earliest real (season >= 1) watched episode, or null when there is none
// (empty history, or only specials).
export function earliestWatched(watched: EpisodeRef[]): EpisodeRef | null {
  let earliest: EpisodeRef | null = null;
  for (const e of watched) {
    if (e.seasonNumber < 1) continue;
    if (!earliest || compare(e, earliest) < 0) earliest = e;
  }
  return earliest;
}

/** The latest real (season >= 1) watched episode, or null (none, or only specials). */
export function latestWatched(watched: EpisodeRef[]): EpisodeRef | null {
  let latest: EpisodeRef | null = null;
  for (const e of watched) {
    if (e.seasonNumber < 1) continue;
    if (!latest || compare(e, latest) > 0) latest = e;
  }
  return latest;
}

/**
 * `seasons` may be any subset of the show's seasons (in any order), as long as
 * every season left out has no unwatched aired episode after the earliest
 * watched one — the caller can skip fetching seasons it already knows are fully
 * watched. Watched entries are a set: a rewatch logged twice counts once.
 */
export function pickNextEpisode(
  watched: EpisodeRef[],
  seasons: SeasonEpisodeList[],
  today: string,
): NextEpisode | null {
  const start = earliestWatched(watched);
  if (!start) return null;

  const seen = new Set(
    watched.map((e) => `${e.seasonNumber}-${e.episodeNumber}`),
  );

  let best: NextEpisode | null = null;
  for (const season of seasons) {
    if (season.seasonNumber < 1 || season.seasonNumber < start.seasonNumber) {
      continue;
    }
    for (const ep of season.episodes) {
      const ref = {
        seasonNumber: season.seasonNumber,
        episodeNumber: ep.episodeNumber,
      };
      if (compare(ref, start) <= 0) continue;
      if (!aired(ep.airDate, today)) continue;
      if (seen.has(`${ref.seasonNumber}-${ref.episodeNumber}`)) continue;
      if (best && compare(ref, best) >= 0) continue;
      best = { ...ref, name: ep.name, airDate: ep.airDate };
    }
  }
  return best;
}

/**
 * The episode a show is waiting on when pickNextEpisode finds nothing aired
 * to watch: the first unwatched episode after the earliest watched one in
 * the loaded seasons, whatever its air date (none aired, or it would have
 * been picked), else TMDB's next scheduled episode (`nextToAir`, from the
 * show detail) when it is after that start and unwatched. null: nothing
 * listed or scheduled (an ended show, or a next season not announced).
 * For Next up's "upcoming" cards (watchlist adds and bumped shows only).
 */
export function pickUpcomingEpisode(
  watched: EpisodeRef[],
  seasons: SeasonEpisodeList[],
  nextToAir: { season: number; episode: number; airDate: string | null } | null,
): NextEpisode | null {
  const start = earliestWatched(watched);
  if (!start) return null;
  const seen = new Set(watched.map((e) => `${e.seasonNumber}-${e.episodeNumber}`));
  let best: NextEpisode | null = null;
  for (const season of seasons) {
    if (season.seasonNumber < 1 || season.seasonNumber < start.seasonNumber) continue;
    for (const ep of season.episodes) {
      const ref = { seasonNumber: season.seasonNumber, episodeNumber: ep.episodeNumber };
      if (compare(ref, start) <= 0 || seen.has(`${ref.seasonNumber}-${ref.episodeNumber}`)) continue;
      if (best && compare(ref, best) >= 0) continue;
      best = { ...ref, name: ep.name, airDate: ep.airDate };
    }
  }
  if (best) return best;
  if (!nextToAir || nextToAir.season < 1) return null;
  const ref = { seasonNumber: nextToAir.season, episodeNumber: nextToAir.episode };
  if (compare(ref, start) <= 0 || seen.has(`${ref.seasonNumber}-${ref.episodeNumber}`)) return null;
  return { ...ref, name: "", airDate: nextToAir.airDate };
}

/**
 * The upcoming card's line, where the episode title goes: "Upcoming · Jan 24"
 * (UTC, like the episode rows; the year when it isn't within the next 60
 * days and in another year), "Upcoming · date TBA" when TMDB has no date.
 */
export function upcomingLabel(airDate: string | null, today: string): string {
  if (!airDate || !/^\d{4}-\d{2}-\d{2}$/.test(airDate)) return "Upcoming · date TBA";
  const d = new Date(`${airDate}T00:00:00Z`);
  const days = Math.round((d.getTime() - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  const withYear = airDate.slice(0, 4) !== today.slice(0, 4) && days > 60;
  const date = d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });
  return `Upcoming · ${date}`;
}

/**
 * True when `watched` covers every episode number 1..episodeCount of a season,
 * i.e. the season holds nothing to suggest and needn't be fetched. (Not
 * "fully watched" in src/lib/fullyWatched.ts's sense, which goes by air
 * dates: this is only about TMDB's episode count.) A season
 * TMDB reports with 0 episodes is never treated as complete (it is cheap to
 * fetch and the count may simply be stale).
 */
export function seasonCountCovered(
  watched: EpisodeRef[],
  seasonNumber: number,
  episodeCount: number,
): boolean {
  if (episodeCount <= 0) return false;
  const nums = new Set(
    watched
      .filter((e) => e.seasonNumber === seasonNumber)
      .map((e) => e.episodeNumber),
  );
  for (let n = 1; n <= episodeCount; n++) {
    if (!nums.has(n)) return false;
  }
  return true;
}

/**
 * Whether logging `target` with "Catch up" ticked would backfill anything:
 * true when some real (season >= 1) episode before it is unwatched, false when
 * every earlier episode is watched, null when that can't be told from what is
 * known (an earlier season's episode count is missing).
 *
 * `seasonEpisodeCounts` maps season number -> TMDB episode count (episodes are
 * taken to be numbered 1..count); a season absent from the map has no episodes,
 * matching the catch-up route, which never fetches a season TMDB doesn't list.
 * Pass null when the counts aren't known at all. Episodes before an episode
 * being logged are taken to have aired.
 */
export function hasEarlierUnwatched(
  watched: EpisodeRef[],
  target: EpisodeRef,
  seasonEpisodeCounts: Record<number, number> | null,
): boolean | null {
  if (target.seasonNumber < 1) return false;
  const seen = new Set(
    watched.map((e) => `${e.seasonNumber}-${e.episodeNumber}`),
  );
  for (let n = 1; n < target.episodeNumber; n++) {
    if (!seen.has(`${target.seasonNumber}-${n}`)) return true;
  }
  if (target.seasonNumber === 1) return false;
  if (!seasonEpisodeCounts) return null;
  for (let s = 1; s < target.seasonNumber; s++) {
    const count = seasonEpisodeCounts[s] ?? 0;
    for (let n = 1; n <= count; n++) {
      if (!seen.has(`${s}-${n}`)) return true;
    }
  }
  return false;
}

/**
 * Whether an episode is already in a watched list — the basis for a new
 * watch's rewatch flag (POST /api/log derives it rather than asking).
 * Malformed entries (non-numeric season/episode) never match.
 */
export function episodeAlreadyWatched(
  watched: { seasonNumber?: unknown; episodeNumber?: unknown }[],
  seasonNumber: number,
  episodeNumber: number,
): boolean {
  return watched.some(
    (e) => e.seasonNumber === seasonNumber && e.episodeNumber === episodeNumber,
  );
}
