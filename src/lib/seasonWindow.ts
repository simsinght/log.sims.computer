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

/**
 * TMDB's change log starts here: a request for earlier dates is refused
 * (400, "The first change record in our database wasn't created until
 * 2012-10-05"), so a season before it has no dated uploads to look for.
 */
export const CHANGE_LOG_START = "2012-10-05";

/** The window cut into the change log's 14-day requests (none before CHANGE_LOG_START). */
export function changeLogSpans(window: { start: string; end: string }): [string, string][] {
  const out: [string, string][] = [];
  const start = window.start < CHANGE_LOG_START ? CHANGE_LOG_START : window.start;
  for (let a = start; a <= window.end; a = shift(a, 14)) {
    const b = shift(a, 13);
    out.push([a, b > window.end ? window.end : b]);
  }
  return out;
}
