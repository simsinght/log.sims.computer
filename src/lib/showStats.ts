/**
 * Lifetime stats for one show, from the account's episode watches (the watch
 * index) plus what the show's TMDB detail already says. Pure: no I/O, no
 * clock, no timezone — the /history Shows view's numbers, unit-tested by
 * scripts/show-stats-check.ts.
 *
 * Definitions (all over each episode's FIRST watch; rewatches never count):
 *  - Count: distinct regular episodes watched (season >= 1). Specials
 *    (season 0) count only when nothing else of the show was watched.
 *  - Aired: aired regular episodes, from the seasons' episode counts up to
 *    TMDB's last aired episode. Complete = every aired episode watched.
 *  - Pace: per season, the time from the first to the last first-watch among
 *    that season's watched episodes; the show's pace is the sum over seasons,
 *    so gaps between seasons don't count. Only seasons with >= 2 plausible
 *    watches contribute; no such season, no pace.
 *  - Binged: over seasons with >= BINGE_MIN_EPISODES plausible watches, at
 *    least BINGE_PER_DAY episodes per day of span (a span under a day counts
 *    as a whole day).
 *  - Plausible: a season whose watches look bulk-marked (an import or a
 *    "mark season watched") is left out of pace and binge: when
 *    BULK_SAME_MINUTE or more first-watches share one minute, or when its span
 *    is shorter than (n - 1) episodes back to back at RUNTIME_SHARE of their
 *    runtime (or FALLBACK_MINUTES each when no runtime is known for free).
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
  binged: boolean;
}

export const BINGE_MIN_EPISODES = 4;
export const BINGE_PER_DAY = 3;
export const BULK_SAME_MINUTE = 3;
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

function plausibleSpan(times: number[], minutesPerEpisode: number): number | null {
  const ts = times.filter((t) => !Number.isNaN(t)).sort((a, b) => a - b);
  if (ts.length < 2) return null;
  const perMinute = new Map<number, number>();
  for (const t of ts) {
    const m = Math.floor(t / MINUTE);
    const c = (perMinute.get(m) ?? 0) + 1;
    if (c >= BULK_SAME_MINUTE) return null;
    perMinute.set(m, c);
  }
  const span = ts[ts.length - 1] - ts[0];
  if (span < (ts.length - 1) * minutesPerEpisode * MINUTE) return null;
  return span;
}

export function showStats(watches: StatWatch[], info: StatShowInfo): ShowStats {
  const bySeason = firstWatches(watches);
  const regular = [...bySeason.keys()].filter((s) => s >= 1);
  const specialsOnly = regular.length === 0 && bySeason.has(0);
  const counted = specialsOnly ? [0] : regular;

  const watched = counted.reduce((n, s) => n + (bySeason.get(s)?.size ?? 0), 0);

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
  let bingeEps = 0;
  let bingeDays = 0;
  for (const s of counted) {
    const eps = bySeason.get(s);
    if (!eps) continue;
    const runtime = info.runtimeBySeason?.[s] ?? info.runtime ?? null;
    const minutes = runtime ? runtime * RUNTIME_SHARE : FALLBACK_MINUTES;
    const span = plausibleSpan([...eps.values()], minutes);
    if (span === null) continue;
    paced = true;
    paceMs += span;
    const n = [...eps.values()].filter((t) => !Number.isNaN(t)).length;
    if (n >= BINGE_MIN_EPISODES) {
      bingeEps += n;
      bingeDays += Math.max(span / DAY, 1);
    }
  }

  return {
    watched,
    specialsOnly,
    aired,
    airedWatched,
    complete,
    paceMs: paced ? paceMs : null,
    binged: bingeDays > 0 && bingeEps / bingeDays >= BINGE_PER_DAY,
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
