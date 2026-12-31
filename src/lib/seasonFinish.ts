/**
 * When you finished a season, and the show: the show page's "Finished" dates
 * (its season rows and the year line). Pure, client-safe, no clock and no
 * timezone: it only picks which log's date is the finish; the browser
 * formats it (timeBuckets.historyDate) after mount.
 *
 * Over each episode's FIRST watch, as everywhere else (showStats,
 * firstWatchedAt): a rewatch never moves a finish, so the date is when you
 * first got through the season. A season's finish is the latest first watch
 * among its aired episodes (1..aired, airedEpisodeCounts), and is known only
 * when every one of them has a dated first watch: an episode missing from
 * the diary, or first watched "date unknown", could have been the last one,
 * so the season has no date rather than a guess. Coarse dates
 * (watchedAtPrecision) compare by the END of their period, and the winner
 * keeps its precision: ten exact watches in March 2019 and one logged only
 * as "2019" finish in "2019", never "Mar 2019". The show's finish is the
 * latest of its aired regular seasons' finishes (specials never count),
 * known only when each of them is.
 */
import { coarsePeriod, earlierWhen, type WatchPrecision, type WatchWhen } from "./watchDate.ts";

export interface FinishWatch {
  season: number;
  episode: number;
  // "" when the log has none (watched, date unknown).
  watchedAt: string;
  watchedAtPrecision?: WatchPrecision;
}

export interface Finishes {
  // Per season number (specials, 0, included): the finish, when known.
  seasons: Record<number, WatchWhen>;
  // The whole show's (regular seasons only), when known.
  show: WatchWhen | null;
}

const DAY = 86_400_000;
// Finer first: the tie-break when two periods end together.
const RANK: Record<string, number> = { exact: 3, day: 2, month: 1, year: 0 };

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * When a dated log's period ends (ms): an exact log's instant; a day's,
 * month's or year's start plus its length (read without a timezone,
 * coarsePeriod, so a month's length is its own). NaN when undated.
 */
export function periodEndMs(w: WatchWhen): number {
  const t = w.watchedAt ? Date.parse(w.watchedAt) : NaN;
  if (Number.isNaN(t)) return NaN;
  switch (w.watchedAtPrecision) {
    case "day":
      return t + DAY;
    case "month": {
      const p = coarsePeriod(w.watchedAt);
      return p ? t + daysInMonth(p.year, p.month) * DAY : t;
    }
    case "year": {
      const p = coarsePeriod(w.watchedAt);
      const leap = p && (p.year % 4 === 0 && (p.year % 100 !== 0 || p.year % 400 === 0));
      return t + (leap ? 366 : 365) * DAY;
    }
    default:
      return t;
  }
}

/** The later finish of two dated logs (period ends; a tie goes to the finer). */
function laterFinish(a: WatchWhen, b: WatchWhen): WatchWhen {
  const ea = periodEndMs(a);
  const eb = periodEndMs(b);
  if (eb !== ea) return eb > ea ? b : a;
  return RANK[b.watchedAtPrecision ?? "exact"] > RANK[a.watchedAtPrecision ?? "exact"] ? b : a;
}

function when(w: WatchWhen): WatchWhen {
  return w.watchedAtPrecision ? { watchedAt: w.watchedAt, watchedAtPrecision: w.watchedAtPrecision } : { watchedAt: w.watchedAt };
}

/**
 * Every season's finish and the show's, from the show's diary watches (the
 * show page's diary read, already loaded for Notes) and its aired episode
 * counts per season (airedEpisodeCounts). A season with nothing aired has
 * none.
 */
export function seasonFinishes(watches: readonly FinishWatch[], aired: Record<number, number>): Finishes {
  const firsts = new Map<string, FinishWatch>();
  for (const w of watches) {
    const key = `${w.season}-${w.episode}`;
    const have = firsts.get(key);
    if (!have || earlierWhen(have, w) === w) firsts.set(key, w);
  }
  const seasons: Record<number, WatchWhen> = {};
  for (const [s, n] of Object.entries(aired)) {
    const season = Number(s);
    if (!Number.isInteger(season) || season < 0 || !(n > 0)) continue;
    let finish: WatchWhen | null = null;
    for (let e = 1; e <= n; e++) {
      const w = firsts.get(`${season}-${e}`);
      if (!w || Number.isNaN(periodEndMs(w))) {
        finish = null;
        break;
      }
      finish = finish ? laterFinish(finish, w) : w;
    }
    if (finish) seasons[season] = when(finish);
  }
  const regular = Object.entries(aired).filter(([s, n]) => Number(s) >= 1 && n > 0);
  let show: WatchWhen | null = null;
  for (const [s] of regular) {
    const f = seasons[Number(s)];
    if (!f) {
      show = null;
      break;
    }
    show = show ? laterFinish(show, f) : f;
  }
  return { seasons, show };
}

/**
 * Whether the show's finish may be called that: TMDB says it has ended (or
 * was cancelled). A show still running that you're caught up on keeps its
 * season dates but gets no show "Finished".
 */
export function showHasEnded(status: string | null | undefined): boolean {
  return status === "Ended" || status === "Canceled" || status === "Cancelled";
}
