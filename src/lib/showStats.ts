/**
 * Lifetime stats for one show, from the account's episode watches (the watch
 * index) plus what the show's TMDB detail already says. Pure: no I/O, no
 * clock, no timezone — the /history Shows view's numbers, unit-tested by
 * scripts/show-stats-check.mjs. The binge rules and why they are what they
 * are: docs/badges.md (keep it in step with the constants below).
 *
 * Definitions (all over each episode's FIRST watch; rewatches never count):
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
 *  - Binge level: judged per season, then for the show by share of episodes.
 *    A season qualifies with >= BINGE_MIN_EPISODES plausible watches; its
 *    rate is episodes per day of its span (a span under a day counts as a
 *    whole day), and its hours per day is those episodes' runtime over the
 *    same days (when its runtime is known). Its level:
 *      0  rate <= BINGE_L1_PER_DAY (1)                 no badge
 *      1  rate >  BINGE_L1_PER_DAY                      "binged"
 *      2  rate >= BINGE_L2_PER_DAY (3)                  red
 *      3  rate >= BINGE_L3_PER_DAY (4), or a binge at
 *         >= BINGE_L3_HOURS_PER_DAY (3) hours a day     fiery
 *    Short episodes count for less: when the season's runtime is known and
 *    under SHORT_EPISODE_MINUTES (30), each counts as SHORT_EPISODE_WEIGHT
 *    (half) an episode toward the rate, so a sitcom needs > 2 a day to be
 *    binged, 6 for red, 8 for fiery (the hours rule is unchanged).
 *    The show's level is the highest L whose seasons (level >= L) hold at
 *    least BINGE_SHARE (half) of the qualifying seasons' episodes; so four
 *    seasons binged to catch up and a fifth watched weekly as it aired still
 *    count as binged, and one slow season can't erase several binged ones.
 *    Gaps between seasons never count.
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

export interface StatWatch {
  season: number;
  episode: number;
  watchedAt: string;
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
  // 0 none, 1 binged, 2 hard (red), 3 fiery; see BINGE_* below.
  bingeLevel: BingeLevel;
  // bingeLevel >= 1.
  binged: boolean;
  // Watched as it aired (see AS_AIRED_* below).
  asAired: boolean;
}

export type BingeLevel = 0 | 1 | 2 | 3;

export const BINGE_MIN_EPISODES = 4;
// Episodes per day of span: above L1 is a binge, from L2 red, from L3 fiery.
export const BINGE_L1_PER_DAY = 1;
export const BINGE_L2_PER_DAY = 3;
export const BINGE_L3_PER_DAY = 4;
// Or fiery at this many hours of runtime a day (when the runtime is known).
export const BINGE_L3_HOURS_PER_DAY = 3;
// Episodes shorter than this on average (runtime known) weigh less: two of
// them count as one toward the per-day rate.
export const SHORT_EPISODE_MINUTES = 30;
export const SHORT_EPISODE_WEIGHT = 0.5;
// The show is binged at a level when seasons at that level or above hold at
// least this share of its qualifying seasons' episodes.
export const BINGE_SHARE = 0.5;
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
export const AS_AIRED_SHARE = BINGE_SHARE;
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

/** Each episode's earliest parseable watch time, grouped by season. */
function firstWatches(watches: StatWatch[]): Map<number, Map<number, number>> {
  const bySeason = new Map<number, Map<number, number>>();
  for (const w of watches) {
    let eps = bySeason.get(w.season);
    if (!eps) bySeason.set(w.season, (eps = new Map()));
    const t = Date.parse(w.watchedAt);
    const have = eps.get(w.episode);
    // NaN marks "watched, time unknown": it counts, but never times anything.
    if (have === undefined || (!Number.isNaN(t) && (Number.isNaN(have) || t < have))) {
      eps.set(w.episode, t);
    }
  }
  return bySeason;
}

function plausibleSpan(times: number[], runtime: number | null): number | null {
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

/** The binge level for `episodes` watched over `days` (>= 1 per season). */
export function bingeLevel(episodes: number, days: number, hours: number | null): BingeLevel {
  if (days <= 0 || episodes <= 0) return 0;
  // `hours` is known only when the season's runtime is.
  const short = hours !== null && (hours * 60) / episodes < SHORT_EPISODE_MINUTES;
  const rate = ((short ? SHORT_EPISODE_WEIGHT : 1) * episodes) / days;
  if (rate <= BINGE_L1_PER_DAY) return 0;
  if (rate >= BINGE_L3_PER_DAY) return 3;
  if (hours !== null && hours / days >= BINGE_L3_HOURS_PER_DAY) return 3;
  if (rate >= BINGE_L2_PER_DAY) return 2;
  return 1;
}

export function showStats(watches: StatWatch[], info: StatShowInfo): ShowStats {
  const bySeason = firstWatches(watches);
  const regular = [...bySeason.keys()].filter((s) => s >= 1);
  const specialsOnly = regular.length === 0 && bySeason.has(0);
  const counted = specialsOnly ? [0] : regular;

  const watched = counted.reduce((n, s) => n + (bySeason.get(s)?.size ?? 0), 0);

  let first = Infinity;
  let last = -Infinity;
  for (const s of counted) {
    for (const t of bySeason.get(s)?.values() ?? []) {
      if (Number.isNaN(t)) continue;
      if (t < first) first = t;
      if (t > last) last = t;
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
  // Qualifying seasons' episode counts by their own level.
  const epsAtLevel = [0, 0, 0, 0];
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
      const days = Math.max(span / DAY, 1);
      epsAtLevel[bingeLevel(n, days, runtime ? (n * runtime) / 60 : null)] += n;
    }
  }

  const total = epsAtLevel.reduce((a, b) => a + b, 0);
  let level: BingeLevel = 0;
  for (let l = 3, atOrAbove = 0; l >= 1; l--) {
    atOrAbove += epsAtLevel[l];
    if (total > 0 && atOrAbove >= BINGE_SHARE * total) {
      level = l as BingeLevel;
      break;
    }
  }
  return {
    watched,
    specialsOnly,
    aired,
    airedWatched,
    complete,
    paceMs: paced ? paceMs : null,
    firstWatchedAt: dated ? new Date(first).toISOString() : null,
    lastWatchedAt: dated ? new Date(last).toISOString() : null,
    bingeLevel: level,
    binged: level > 0,
    asAired: judgedEps > 0 && asAiredEps >= AS_AIRED_SHARE * judgedEps,
  };
}

/** "8 of 10 episodes", "All 10 episodes", "3 episodes", "2 specials". */
export function countLabel(s: ShowStats): string {
  const plural = (n: number, one: string, many: string) =>
    `${n} ${n === 1 ? one : many}`;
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
