/**
 * The dates the season backdrop pick looks at (src/lib/seasonBackdrop.ts).
 * Pure: scripts/season-backdrop-check.ts loads it standalone.
 */
const LEAD_DAYS = 60;
const TAIL_DAYS = 30;

const DAY = 86_400_000;
const shift = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** The season's window: [first episode - LEAD_DAYS, last aired episode + TAIL_DAYS], capped at today; null before it airs. */
export function seasonWindow(airDates: (string | null)[], today: string): { start: string; end: string } | null {
  const aired = airDates.filter((d): d is string => typeof d === "string" && d <= today).sort();
  if (aired.length === 0) return null;
  const end = shift(aired[aired.length - 1], TAIL_DAYS);
  return { start: shift(aired[0], -LEAD_DAYS), end: end > today ? today : end };
}

/** The window cut into the change log's 14-day requests. */
export function changeLogSpans(window: { start: string; end: string }): [string, string][] {
  const out: [string, string][] = [];
  for (let a = window.start; a <= window.end; a = shift(a, 14)) {
    const b = shift(a, 13);
    out.push([a, b > window.end ? window.end : b]);
  }
  return out;
}

/**
 * Once a season's leading candidate has been passed over as a repeat of the
 * season poster, a later candidate is taken only if it is supported key art
 * in its own right: at least one vote, and a vote average of at least 1 out
 * of 10 (below that its voters marked it down). Otherwise the page keeps
 * today's choice rather than dig down to a lesser image (Atlanta S4: past
 * its key art, which repeats the poster, the next passing image is a scene
 * grab rated 0.9 by 7 voters).
 */
export function supportedAfterRepeat(c: { voteCount: number; voteAverage: number }): boolean {
  return c.voteCount >= 1 && c.voteAverage >= 1;
}
