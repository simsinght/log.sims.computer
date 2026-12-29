/**
 * Lifetime stats for one show, from the account's episode watches (the watch
 * index) plus what the show's TMDB detail already says. Pure: no I/O, no
 * clock, no timezone — the /history Shows view's numbers, unit-tested by
 * scripts/show-stats-check.mjs. The binge rules and why they are what they
 * are: docs/badges.md (keep it in step with the constants below).
 *
 * Definitions (all over each episode's FIRST watch; rewatches never count).
 * An undated watch ("date unknown") is that episode's first watch, before
 * any dated one: it counts toward the count and completion, but takes no part
 * in the date range, pace, binge or "as it aired" — so a show watched only
 * undated has no dates and no pace line or badge. A first watch known only to
 * the month or year (watchedAtPrecision) is treated like an undated one for
 * everything that times (pace, binge, as it aired) but still bounds the date
 * range, at its precision; a day-precision one times at day resolution (its
 * watchedAt is that day's local midnight):
 *  - Count: distinct regular episodes watched (season >= 1). Specials
 *    (season 0) count only when nothing else of the show was watched.
 *  - Aired: aired regular episodes, from the seasons' episode counts up to
 *    TMDB's last aired episode. Complete = every aired episode watched.
 *  - Watched from/to: the earliest and latest first-watch among the counted
 *    episodes (bulk-marked ones included), for the row's date range.
 *  - Pace: per season, the time from the first to the last first-watch among
 *    that season's watched episodes; the show's pace is the sum over seasons,
 *    so gaps between seasons don't count. Only seasons with >= 2 plausible
 *    watches contribute; no such season, no pace.
 *  - Binge level: pooled over the seasons with >= BINGE_MIN_EPISODES
 *    plausible watches. The rate is in standard episodes a day: the pooled
 *    episodes' minutes (each season's runtime per episode, or
 *    BINGE_STANDARD_EPISODE_MINUTES (45) when unknown) over 45, per day of
 *    their spans summed (each season's own span; a span under a day counts as
 *    a whole day). Gaps between seasons never count. So a long episode counts
 *    for more than one, a short one for less. Level (BINGE_LEVEL_MIN):
 *      0  rate <= 1                                     no badge
 *      1  rate >  1  (more than 45 min a day)           smoldering
 *      2  rate >= 2  (1 h 30)                           flickering
 *      3  rate >= 3  (2 h 15)                           kindling
 *      4  rate >= 4  (3 h)                              fire
 *    Pooling lets one fast season carry a slow one (and the reverse); the
 *    Seasons view, which runs this per season, shows each season's own level.
 *  - As it aired: see the AS_AIRED_* constants. A bulk-marked season never
 *    qualifies (but still counts as judged).
 *  - Plausible: a season whose watches look bulk-marked (an import or a
 *    "mark season watched") is left out of pace and binge: when the
 *    first-watches sharing one minute are more than one sitting-day of
 *    viewing (count x runtime > BULK_MAX_HOURS; with no runtime known,
 *    BULK_FALLBACK_EPISODES or more), or when its span is shorter than
 *    (n - 1) episodes back to back at RUNTIME_SHARE of their runtime (or
 *    FALLBACK_MINUTES each when no runtime is known for free). A night's
 *    episodes logged together (a few in one minute) stay plausible.
 */

import { earlierWhen, isTimed, type WatchPrecision } from "./watchDate.ts";

export interface StatWatch {
  season: number;
  episode: number;
  watchedAt: string;
  watchedAtPrecision?: WatchPrecision;
}

export interface StatShowInfo {
  // Episode counts per season from TMDB (specials included or not).
  seasons: { seasonNumber: number; episodeCount: number }[];
  lastAired: { season: number; episode: number } | null;
  // Minutes per episode: per season when known (cached season listings),
  // else a show-wide figure.
  runtimeBySeason?: Record<number, number | null | undefined>;
  runtime?: number | null;
  // Per season, each listed episode's air date ("YYYY-MM-DD" or null), from
  // the season listing; a season without a listing can't be judged "as it
  // aired".
  airDatesBySeason?: Record<number, Record<number, string | null> | undefined>;
}

export interface ShowStats {
  // Distinct episodes counted (regular ones; specials when only specials).
  watched: number;
  specialsOnly: boolean;
  // Aired regular episodes; null when unknown.
  aired: number | null;
  // Aired episodes watched (<= aired), for the progress line.
  airedWatched: number;
  complete: boolean;
  // Summed per-season span in ms; null when there's no pace to show.
  paceMs: number | null;
  // Earliest and latest first-watch among the counted episodes (ISO
  // instants); null when none has a time. Formatted in the viewer's zone.
  firstWatchedAt: string | null;
  lastWatchedAt: string | null;
  // Their precision when coarse (watchedAtPrecision); absent when exact.
  firstWatchedPrecision?: WatchPrecision;
  lastWatchedPrecision?: WatchPrecision;
  // 0 none, 1 smoldering, 2 flickering, 3 kindling, 4 fire; see BINGE_* and
  // bingeStage below.
  bingeLevel: BingeLevel;
  // bingeLevel >= 1.
  binged: boolean;
  // Watched as it aired (see AS_AIRED_* below).
  asAired: boolean;
}

export type BingeLevel = 0 | 1 | 2 | 3 | 4;

export const BINGE_MIN_EPISODES = 4;
// The binge rate's unit: a standard episode is this many minutes of runtime
// (and an episode whose runtime is unknown counts as exactly one).
export const BINGE_STANDARD_EPISODE_MINUTES = 45;
// Standard episodes a day where levels 1-4 start: level 1 is strictly more
// than BINGE_LEVEL_MIN[0] (one episode a day is not a binge), the others from
// their value on.
export const BINGE_LEVEL_MIN = [1, 2, 3, 4] as const;
// Same-minute first-watches beyond one sitting-day of viewing are bulk marks.
// "As it aired": a season released over at least AS_AIRED_MIN_RELEASE_DAYS
// (an all-at-once drop never qualifies), with at least AS_AIRED_MIN_EPISODES
// episodes that have both an air date and a timed first watch, of which at
// least AS_AIRED_IN_WINDOW_SHARE were first watched within
// AS_AIRED_WINDOW_DAYS after the air date (up to AS_AIRED_EARLY_DAYS before,
// for time zones). The show gets it when such seasons hold at least
// AS_AIRED_SHARE of the judged seasons' (enough dated episodes) episodes.
export const AS_AIRED_MIN_RELEASE_DAYS = 21;
export const AS_AIRED_MIN_EPISODES = 4;
export const AS_AIRED_IN_WINDOW_SHARE = 0.75;
export const AS_AIRED_WINDOW_DAYS = 7;
export const AS_AIRED_EARLY_DAYS = 1;
export const AS_AIRED_SHARE = 0.5;
export const BULK_MAX_HOURS = 6;
export const BULK_FALLBACK_EPISODES = 8;
export const RUNTIME_SHARE = 0.75;
export const FALLBACK_MINUTES = 10;

const MINUTE = 60_000;
const DAY = 86_400_000;

/** Aired regular episodes per season (season >= 1), or null if unknown. */
export function airedBySeason(
  info: Pick<StatShowInfo, "seasons" | "lastAired">,
): Map<number, number> | null {
  const last = info.lastAired;
  if (!last || last.season < 1) return null;
  const out = new Map<number, number>();
  for (const s of info.seasons) {
    if (s.seasonNumber < 1) continue;
    const n =
      s.seasonNumber < last.season
        ? s.episodeCount
        : s.seasonNumber === last.season
          ? last.episode
          : 0;
    if (n > 0) out.set(s.seasonNumber, n);
  }
  return out.size ? out : null;
}

/**
 * Each episode's first watch, grouped by season: the earliest by watchedAt,
 * an undated watch ("watched, date unknown") earlier than any dated one (a
 * later dated watch of it is a rewatch).
 */
function firstWatchLogs(watches: StatWatch[]): Map<number, Map<number, StatWatch>> {
  const bySeason = new Map<number, Map<number, StatWatch>>();
  for (const w of watches) {
    let eps = bySeason.get(w.season);
    if (!eps) bySeason.set(w.season, (eps = new Map()));
    const have = eps.get(w.episode);
    if (have === undefined || earlierWhen(have, w) === w) eps.set(w.episode, w);
  }
  return bySeason;
}

/**
 * firstWatchLogs as times: NaN for a first watch that times nothing (undated,
 * or known only to the month or year) — it counts, but never times anything.
 */
function firstTimes(logs: Map<number, Map<number, StatWatch>>): Map<number, Map<number, number>> {
  const out = new Map<number, Map<number, number>>();
  for (const [s, eps] of logs) {
    const m = new Map<number, number>();
    for (const [e, w] of eps) m.set(e, isTimed(w) ? Date.parse(w.watchedAt) : NaN);
    out.set(s, m);
  }
  return out;
}

export function plausibleSpan(times: number[], runtime: number | null): number | null {
  const ts = times.filter((t) => !Number.isNaN(t)).sort((a, b) => a - b);
  if (ts.length < 2) return null;
  // A same-minute cluster is a bulk mark only when it couldn't be one
  // sitting-day of viewing logged together.
  const maxCluster = runtime
    ? Math.floor((BULK_MAX_HOURS * 60) / runtime)
    : BULK_FALLBACK_EPISODES - 1;
  const perMinute = new Map<number, number>();
  for (const t of ts) {
    const m = Math.floor(t / MINUTE);
    const c = (perMinute.get(m) ?? 0) + 1;
    if (c > maxCluster) return null;
    perMinute.set(m, c);
  }
  const minutesPerEpisode = runtime ? runtime * RUNTIME_SHARE : FALLBACK_MINUTES;
  const span = ts[ts.length - 1] - ts[0];
  if (span < (ts.length - 1) * minutesPerEpisode * MINUTE) return null;
  return span;
}

/** A TMDB air date ("2026-11-27") as the UTC midnight it names, or null. */
function airMs(d: string | null | undefined): number | null {
  const m = d ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(d) : null;
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/**
 * One season, as it aired? null when it can't be judged (no listing, or
 * fewer than AS_AIRED_MIN_EPISODES episodes with an air date and a timed
 * first watch); else whether it qualifies, and over how many episodes.
 */
function seasonAsAired(
  firsts: Map<number, number>,
  airs: Record<number, string | null> | undefined,
  plausible: boolean,
): { n: number; ok: boolean } | null {
  if (!airs) return null;
  const released = Object.values(airs)
    .map(airMs)
    .filter((t): t is number => t !== null);
  let n = 0;
  let inWindow = 0;
  for (const [ep, t] of firsts) {
    const a = airMs(airs[ep]);
    if (a === null || Number.isNaN(t)) continue;
    n++;
    // The air date is a calendar day: the window runs from a day before it
    // to the end of the WINDOW_DAYS-th day after it.
    if (t >= a - AS_AIRED_EARLY_DAYS * DAY && t < a + (AS_AIRED_WINDOW_DAYS + 1) * DAY) inWindow++;
  }
  if (n < AS_AIRED_MIN_EPISODES) return null;
  const spread = released.length ? Math.max(...released) - Math.min(...released) : 0;
  const ok =
    plausible &&
    spread >= AS_AIRED_MIN_RELEASE_DAYS * DAY &&
    inWindow >= AS_AIRED_IN_WINDOW_SHARE * n;
  return { n, ok };
}

/**
 * The binge level for `minutes` of runtime watched over `days` (>= 1 per
 * season): standard episodes (BINGE_STANDARD_EPISODE_MINUTES) a day against
 * BINGE_LEVEL_MIN.
 */
export function bingeLevel(minutes: number, days: number): BingeLevel {
  if (days <= 0 || minutes <= 0) return 0;
  const rate = minutes / BINGE_STANDARD_EPISODE_MINUTES / days;
  const [l1, l2, l3, l4] = BINGE_LEVEL_MIN;
  if (rate >= l4) return 4;
  if (rate >= l3) return 3;
  if (rate >= l2) return 2;
  if (rate > l1) return 1;
  return 0;
}

/**
 * How a binge level is drawn: the same fire at four sizes, so the ladder
 * reads as one fire growing (src/components/BingeBadge.tsx draws them).
 *   1 smoldering  the word glowing warm, a curl of smoke, now and then a spark
 *   2 flickering  a couple of small flames licking at the word's foot
 *   3 kindling    a lopsided little fire under the word
 *   4 fire        the word on a fire (the top stage)
 * The names are the URL's ?binge= values, each tied to its picture: when the
 * fourth level came in (8 Dec 2026) the new picture went in between, so an
 * older ?binge=kindling or ?binge=fire link still shows the same drawing.
 * The thresholds are the levels' (BINGE_LEVEL_MIN above); this only names
 * the picture. Anything else (0, a missing level on an old cached page) has
 * no stage and draws nothing.
 */
export type BingeStage = "smoldering" | "flickering" | "kindling" | "fire";

export const BINGE_STAGES: readonly BingeStage[] = ["smoldering", "flickering", "kindling", "fire"];

export function bingeStage(level: number | null | undefined): BingeStage | null {
  if (typeof level !== "number" || !Number.isFinite(level) || level < 1) return null;
  return BINGE_STAGES[Math.min(Math.floor(level), BINGE_STAGES.length) - 1];
}

export function showStats(watches: StatWatch[], info: StatShowInfo): ShowStats {
  const logs = firstWatchLogs(watches);
  const bySeason = firstTimes(logs);
  const regular = [...bySeason.keys()].filter((s) => s >= 1);
  const specialsOnly = regular.length === 0 && bySeason.has(0);
  const counted = specialsOnly ? [0] : regular;

  const watched = counted.reduce((n, s) => n + (bySeason.get(s)?.size ?? 0), 0);

  // The range runs over every first watch with a date, coarse ones included.
  let first = Infinity;
  let last = -Infinity;
  let firstP: WatchPrecision | undefined;
  let lastP: WatchPrecision | undefined;
  for (const s of counted) {
    for (const w of logs.get(s)?.values() ?? []) {
      const t = Date.parse(w.watchedAt);
      if (Number.isNaN(t)) continue;
      if (t < first) [first, firstP] = [t, w.watchedAtPrecision];
      if (t > last) [last, lastP] = [t, w.watchedAtPrecision];
    }
  }
  const dated = Number.isFinite(first);

  const airedMap = airedBySeason(info);
  let aired: number | null = null;
  let airedWatched = 0;
  let complete = false;
  if (airedMap && !specialsOnly) {
    aired = 0;
    for (const [s, n] of airedMap) {
      aired += n;
      const eps = bySeason.get(s);
      if (eps) for (const e of eps.keys()) if (e >= 1 && e <= n) airedWatched++;
    }
    complete = airedWatched === aired;
  }

  let paceMs = 0;
  let paced = false;
  let bingeMinutes = 0;
  let bingeDays = 0;
  // Episodes in seasons judged "as it aired", and in those that were.
  let judgedEps = 0;
  let asAiredEps = 0;
  for (const s of counted) {
    const eps = bySeason.get(s);
    if (!eps) continue;
    const runtime = info.runtimeBySeason?.[s] ?? info.runtime ?? null;
    const span = plausibleSpan([...eps.values()], runtime);
    const aired = seasonAsAired(eps, info.airDatesBySeason?.[s], span !== null);
    if (aired) {
      judgedEps += aired.n;
      if (aired.ok) asAiredEps += aired.n;
    }
    if (span === null) continue;
    paced = true;
    paceMs += span;
    const n = [...eps.values()].filter((t) => !Number.isNaN(t)).length;
    if (n >= BINGE_MIN_EPISODES) {
      bingeMinutes += n * (runtime || BINGE_STANDARD_EPISODE_MINUTES);
      bingeDays += Math.max(span / DAY, 1);
    }
  }

  const level = bingeLevel(bingeMinutes, bingeDays);
  return {
    watched,
    specialsOnly,
    aired,
    airedWatched,
    complete,
    paceMs: paced ? paceMs : null,
    firstWatchedAt: dated ? new Date(first).toISOString() : null,
    lastWatchedAt: dated ? new Date(last).toISOString() : null,
    ...(dated && firstP ? { firstWatchedPrecision: firstP } : {}),
    ...(dated && lastP ? { lastWatchedPrecision: lastP } : {}),
    bingeLevel: level,
    binged: level > 0,
    asAired: judgedEps > 0 && asAiredEps >= AS_AIRED_SHARE * judgedEps,
  };
}

/** "8 of 10 episodes", "All 10 episodes", "3 episodes", "2 specials". */
export function countLabel(s: ShowStats): string {
  const plural = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`;
  // A History row with nothing counted: a show or season someone rated,
  // wrote about or logged as a whole (Popfeed), never counted as episodes.
  if (s.watched === 0) return "Watched";
  if (s.specialsOnly) return plural(s.watched, "special", "specials");
  if (s.complete && s.aired) {
    return s.aired === 1 ? "1 episode" : `All ${s.aired} episodes`;
  }
  // Aired episodes watched, so it never reads "12 of 10" when TMDB numbers a
  // season differently from what was logged.
  if (s.aired) return `${s.airedWatched} of ${plural(s.aired, "episode", "episodes")}`;
  return plural(s.watched, "episode", "episodes");
}

/** "in a day", "in 12 days" — days rounded, a day at the least. */
export function paceLabel(paceMs: number): string {
  const days = Math.max(1, Math.round(paceMs / DAY));
  return days === 1 ? "in a day" : `in ${days} days`;
}
