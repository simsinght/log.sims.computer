/**
 * TMDB's audience score, as one quiet line on the show, season and episode
 * pages ("TMDB 8.9 · 19k votes"). The numbers are TMDB's vote_average and
 * vote_count from responses tvlog already fetches and caches (show detail,
 * season, episode); nothing extra is requested.
 *
 * No imports, erasable TS only: scripts/tmdb-score-check.ts loads it under
 * Node's strip-types.
 */

/** Fewer votes than this and the average says little: no line. */
export const MIN_TMDB_VOTES = 25;

/** TMDB's 0–10 average, else null (absent, not a number, or 0: TMDB's "no votes"). */
export function voteAverage(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 10 ? v : null;
}

/** A vote count, else null. */
export function voteCount(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

/** 589 → "589", 1234 → "1.2k", 19378 → "19k", 1_250_000 → "1.3M". */
export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${trim((n / 1000).toFixed(1))}k`;
  if (n < 999_500) return `${Math.round(n / 1000)}k`;
  if (n < 10_000_000) return `${trim((n / 1_000_000).toFixed(1))}M`;
  return `${Math.round(n / 1_000_000)}M`;
}

function trim(s: string): string {
  return s.endsWith(".0") ? s.slice(0, -2) : s;
}

function score(avg: number): string {
  return `TMDB ${avg.toFixed(1)}`;
}

/** The show or episode line: null without an average or under the vote floor. */
export function tmdbScoreLine(average: number | null | undefined, count: number | null | undefined): string | null {
  const a = voteAverage(average);
  const c = voteCount(count);
  if (a === null || c === null || c < MIN_TMDB_VOTES) return null;
  return `${score(a)} · ${compactCount(c)} ${c === 1 ? "vote" : "votes"}`;
}

/**
 * The season line. TMDB gives a season an average but no count, so it shows
 * only when at least one of its episodes reaches the floor; just the score.
 */
export function seasonScoreLine(
  average: number | null | undefined,
  episodeCounts: (number | null | undefined)[] | null | undefined,
): string | null {
  const a = voteAverage(average);
  if (a === null || !episodeCounts?.some((c) => (voteCount(c) ?? 0) >= MIN_TMDB_VOTES)) return null;
  return score(a);
}
