/**
 * Marking a show's episodes watched (the show rating sheet's "Mark seasons
 * watched", src/components/ShowMarking.tsx in RatingSheet): a chosen season N
 * marks every aired, unlogged episode of the regular seasons up to N, all at
 * the sheet's one Watch date. Pure helpers shared by the
 * catch-up route's "through" scope and the sheet; standalone-loadable
 * (erasable TS, no "@/" imports) for scripts/show-log-check.ts.
 *
 * The rules:
 *  - regular seasons only (specials, season 0, never), as the catch-up's
 *    other scopes;
 *  - aired episodes only (an air date on or before today; none = not aired);
 *  - an episode already on the shelf item (watchedEpisodes) is never
 *    written again;
 *  - the sheet only adds: its slider can't go below the first season not
 *    fully watched (sliderFloor), so a choice always marks something;
 *  - nothing is marked without a chosen season and a date.
 */

export interface SeasonEpisodes {
  season: number;
  episodes: { episodeNumber: number; airDate: string | null; tmdbId: string | null }[];
}

export interface Candidate {
  season: number;
  episode: number;
  tmdbId: string | null;
}

/** One regular season as the sheet sees it. */
export interface SeasonCount {
  season: number;
  // Aired episodes.
  aired: number;
  // Aired episodes not yet on the shelf item (what marking it would log).
  unwatched: number;
  // The season's last aired episode's air date (YYYY-MM-DD; the sheet's
  // "Air date"), absent when none is dated.
  lastAired?: string;
}

export function aired(airDate: string | null, today: string): boolean {
  return airDate !== null && airDate <= today;
}

/**
 * The episodes to log: aired, not yet watched, in `seasons` (callers pass
 * only the seasons in scope: regular ones, or the one season asked for), in
 * episode order. `before` (the catch-up's
 * own scope) stops at that episode of its season.
 */
export function pickCandidates(
  seasons: SeasonEpisodes[],
  watched: ReadonlySet<string>,
  today: string,
  before?: { season: number; episode: number },
): Candidate[] {
  const out: Candidate[] = [];
  for (const s of seasons) {
    for (const ep of s.episodes) {
      if (before && s.season === before.season && ep.episodeNumber >= before.episode) continue;
      if (!aired(ep.airDate, today)) continue;
      if (watched.has(`${s.season}-${ep.episodeNumber}`)) continue;
      out.push({ season: s.season, episode: ep.episodeNumber, tmdbId: ep.tmdbId });
    }
  }
  return out.sort((a, b) => (a.season !== b.season ? a.season - b.season : a.episode - b.episode));
}

/** Per regular season with at least one aired episode: aired and unwatched counts. */
export function seasonCounts(seasons: SeasonEpisodes[], watched: ReadonlySet<string>, today: string): SeasonCount[] {
  const out: SeasonCount[] = [];
  for (const s of [...seasons].sort((a, b) => a.season - b.season)) {
    if (s.season < 1) continue;
    const airedEps = s.episodes.filter((e) => aired(e.airDate, today));
    if (airedEps.length === 0) continue;
    const last = airedEps.reduce<string | null>((m, e) => (e.airDate && (!m || e.airDate > m) ? e.airDate : m), null);
    out.push({
      season: s.season,
      aired: airedEps.length,
      unwatched: airedEps.filter((e) => !watched.has(`${s.season}-${e.episodeNumber}`)).length,
      ...(last ? { lastAired: last } : {}),
    });
  }
  return out;
}

/**
 * How many of the slider's stops (seasons, in order) are already fully
 * watched from the first one on: the slider's floor. 0 when the first
 * season still has an unwatched episode.
 */
export function watchedThrough(seasons: SeasonCount[]): number {
  let n = 0;
  while (n < seasons.length && seasons[n].unwatched === 0) n++;
  return n;
}

/**
 * The slider's lowest stop (1-based): the first season not fully watched
 * (a target always marks something); the last season when all are watched.
 */
export function sliderFloor(seasons: SeasonCount[]): number {
  return Math.min(seasons.length, watchedThrough(seasons) + 1);
}

/** A stop clamped to the slider's range: never below the floor (the sheet only adds). */
export function clampStop(stop: number, seasons: SeasonCount[]): number {
  if (seasons.length === 0) return 0;
  return Math.min(seasons.length, Math.max(sliderFloor(seasons), Math.round(stop)));
}

/** Episodes that marking through `stop` (1-based) would log. */
export function toMark(seasons: SeasonCount[], stop: number): number {
  return seasons.slice(0, Math.max(0, stop)).reduce((n, s) => n + s.unwatched, 0);
}

/** PDS write points for marking `episodes`: one create each plus the shelf item's update. */
export function markCost(episodes: number, points = { create: 3, update: 2 }): number {
  return episodes === 0 ? 0 : points.update + episodes * points.create;
}

/**
 * The "Mark seasons watched" row's value for a chosen stop (1-based on the
 * slider): "All seasons" on the slider's last cell, else "Up to Season N".
 */
export function markingValueLabel(stop: number, labels: readonly number[]): string {
  return stop === labels.length ? "All seasons" : `Up to Season ${labels[stop - 1]}`;
}

/**
 * The aired regular seasons' numbers, from the show detail alone (the
 * sheet's slider before its counts arrive, the season reads of the show
 * page's fully-watched check, and the season list's aired counts):
 *  - nothing aired (no last aired episode): none;
 *  - TMDB's newest aired episode in a regular season N: every listed
 *    regular season from 1 to N (a later one has not started);
 *  - newest aired episode a special (season 0; it says nothing about the
 *    regular seasons): every listed regular season up to the newest one
 *    known to have started, by its premiere date (TMDB's season air_date,
 *    the first episode's) on or before `today`, or by the next scheduled
 *    episode (next_episode_to_air: episode 1 of season N means 1 to N-1
 *    aired; a later episode, 1 to N). A season with no premiere date before
 *    one that started still counts; one after doesn't.
 * An announced season with episodes listed but not yet premiered is never
 * included. Episode-level air dates still decide what counts as aired
 * (seasonCounts): this only picks which seasons to read and offer.
 */
export function airedSeasonNumbers(
  show: {
    seasons: { seasonNumber: number; airDate?: string | null }[];
    lastAired: { season: number } | null;
    nextToAir?: { season: number; episode: number } | null;
  },
  today: string,
): number[] {
  const last = show.lastAired;
  if (!last) return [];
  const regular = show.seasons.filter((s) => s.seasonNumber >= 1);
  let newest = last.season;
  if (newest < 1) {
    newest = 0;
    for (const s of regular) {
      if (s.airDate && s.airDate <= today) newest = Math.max(newest, s.seasonNumber);
    }
    const next = show.nextToAir;
    if (next && next.season >= 1) newest = Math.max(newest, next.episode > 1 ? next.season : next.season - 1);
  }
  return regular
    .map((s) => s.seasonNumber)
    .filter((n) => n <= newest)
    .sort((a, b) => a - b);
}

/**
 * Each listed season's aired episodes, from the show detail alone (the show
 * page's season list: "N of M watched", M from here), agreeing with the
 * season page's fully-watched rule (every aired episode logged) without a
 * season read per row:
 *  - a regular season not aired (airedSeasonNumbers): 0;
 *  - the season of TMDB's newest aired episode: that episode's number;
 *  - the season of the next scheduled episode (a special aired last): the
 *    episodes before it;
 *  - any other aired regular season: all its episodes (episodeCount);
 *  - specials (season 0): episodeCount, as before (the summary has no aired
 *    count for them, and the season page never calls them fully watched).
 * Never more than episodeCount (a show numbered across seasons).
 */
export function airedEpisodeCounts(
  show: {
    seasons: { seasonNumber: number; episodeCount: number; airDate?: string | null }[];
    lastAired: { season: number; episode: number } | null;
    nextToAir?: { season: number; episode: number } | null;
  },
  today: string,
): Record<number, number> {
  const airedSeasons = new Set(airedSeasonNumbers(show, today));
  const last = show.lastAired;
  const next = show.nextToAir;
  const out: Record<number, number> = {};
  for (const s of show.seasons) {
    let n: number;
    if (s.seasonNumber < 1) n = s.episodeCount;
    else if (!airedSeasons.has(s.seasonNumber)) n = 0;
    else if (last && last.season === s.seasonNumber) n = last.episode;
    else if (next && next.season === s.seasonNumber) n = next.episode - 1;
    else n = s.episodeCount;
    out[s.seasonNumber] = Math.max(0, Math.min(n, s.episodeCount));
  }
  return out;
}

/**
 * How much of a show's aired regular episodes are logged, 0–100, rounded
 * down (the show page's year line: "[eye] 43%"). Specials (season 0) count
 * in neither part; aired is airedEpisodeCounts' (the season list's "of M"),
 * and a logged episode counts when its number is within its season's aired
 * count. Never 100: only fullyWatched (season details) says a show is done,
 * so a summary that rounds up to every episode reads 99. At least 1 once
 * anything counted is logged. null when nothing regular has aired.
 */
export function airedWatchedPercent(
  show: Parameters<typeof airedEpisodeCounts>[0],
  watched: readonly { seasonNumber: number; episodeNumber: number }[],
  today: string,
): number | null {
  const aired = airedEpisodeCounts(show, today);
  let total = 0;
  for (const s of show.seasons) if (s.seasonNumber >= 1) total += aired[s.seasonNumber] ?? 0;
  if (total === 0) return null;
  const seen = new Set<string>();
  for (const w of watched) {
    if (w.seasonNumber < 1 || w.episodeNumber < 1 || w.episodeNumber > (aired[w.seasonNumber] ?? 0)) continue;
    seen.add(`${w.seasonNumber}-${w.episodeNumber}`);
  }
  if (seen.size === 0) return 0;
  return Math.min(99, Math.max(1, Math.floor((seen.size * 100) / total)));
}

/** The show page's year-line status (src/app/show/[tmdbId]/page.tsx ProgressMark). */
export type ShowProgress = { kind: "watched" } | { kind: "watching"; percent: number | null };

/**
 * The year line's status, from what you've watched, whatever shelf the show
 * is on (the watchlist included: a show put on it keeps its episodes, and
 * its progress): the green eye when fully watched (`done`) or shelved as
 * Watched; the eye and the percentage once any aired regular episode is
 * logged (`percent`, airedWatchedPercent) or while shelved as Watching;
 * else nothing.
 */
export function showProgress(listState: string | null, done: boolean, percent: number | null): ShowProgress | null {
  if (done || listState === "watched") return { kind: "watched" };
  if (listState === "watching" || (percent ?? 0) > 0) return { kind: "watching", percent };
  return null;
}

/**
 * Fully watched: every aired regular episode logged (the marking's own
 * definition: seasonCounts, so specials and unaired episodes never count).
 * Nothing aired is never fully watched. For a show pass every aired regular
 * season; for a season, that one. The Log sheet then offers no dates and the
 * control reads "Review" (src/components/RatingButton.tsx).
 */
export function fullyWatched(seasons: SeasonEpisodes[], watched: ReadonlySet<string>, today: string): boolean {
  const counts = seasonCounts(seasons, watched, today);
  return counts.length > 0 && counts.every((c) => c.unwatched === 0);
}

/**
 * A cheap first test before fetching every season of a show: false when the
 * logged regular episodes are fewer than the show's aired ones by TMDB's
 * summary (earlier regular seasons' episode counts plus the last aired
 * episode's number in its season), so the page reads no season details for
 * a show plainly not finished. True means "check the seasons".
 */
export function mayBeFullyWatched(
  show: { seasons: { seasonNumber: number; episodeCount: number }[]; lastAired: { season: number; episode: number } | null },
  watched: ReadonlySet<string>,
): boolean {
  const last = show.lastAired;
  if (!last) return false;
  const regular = [...watched].filter((k) => !k.startsWith("0-")).length;
  if (regular === 0) return false;
  // A special aired last: no estimate, check the seasons.
  if (last.season < 1) return true;
  const aired =
    show.seasons.filter((s) => s.seasonNumber >= 1 && s.seasonNumber < last.season).reduce((n, s) => n + s.episodeCount, 0) +
    last.episode;
  return regular >= aired;
}
