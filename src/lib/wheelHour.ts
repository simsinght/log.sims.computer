/**
 * Pure date logic for the date wheels' hour column (WheelDatePicker): which
 * hours a day has, the rolling window of rows the column scrolls through,
 * and the "never in the future" clamp.
 *
 * The hour column is a strip of days, each one a "no time" row followed by
 * that day's hours:
 *
 *   …  10 PM  11 PM │  –  12 AM  1 AM  …  11 PM │  –  12 AM  …
 *        day D−1    │          day D            │   day D+1
 *
 * so scrolling down past 11 PM moves to the next day (and back up past
 * 12 AM to the one before), and the "–" row that starts each day means "that
 * day, no time chosen". Hours are real instants, not wall-clock numbers: a
 * spring-forward day has 23 rows of hours, a fall-back day 25 (1 AM twice).
 *
 * Pure: no React, no DOM; local time is the runtime's timezone.
 */

export const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** 00:00 local of `d`'s calendar day (or the day's first instant, where midnight is skipped). */
export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** A stable key for `d`'s local calendar day. */
export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/** The calendar day `n` days from `d`'s (start of day; months and years roll over). */
export function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** `day` (a calendar date) at `timeOf`'s local time of day. */
export function atTimeOf(day: Date, timeOf: Date): Date {
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    timeOf.getHours(),
    timeOf.getMinutes(),
    timeOf.getSeconds(),
    0,
  );
}

/**
 * The start of the hour `d` falls in, as a real instant (so the second 1:30
 * AM of a fall-back night floors to the second 1 AM, not the first).
 */
export function floorHour(d: Date): Date {
  return new Date(
    d.getTime() -
      (d.getMinutes() * 60_000 + d.getSeconds() * 1000 + d.getMilliseconds()),
  );
}

/**
 * The hours of `day`'s local date as instants, one per real hour (23 on a
 * spring-forward day, 25 on a fall-back one), none after the hour `now` is in.
 */
export function hoursOfDay(day: Date, now: Date): Date[] {
  const out: Date[] = [];
  const last = floorHour(now).getTime();
  const start = startOfDay(day);
  for (let t = start.getTime(); t <= last; t += HOUR_MS) {
    const at = new Date(t);
    if (!sameDay(at, start)) break;
    out.push(at);
    // A day is at most 25 hours; stop runaway loops on odd zone data.
    if (t - start.getTime() > DAY_MS + HOUR_MS) break;
  }
  return out;
}

/** One row of the hour column: `at` null is the day's "no time" row. */
export interface HourRow {
  day: Date;
  at: Date | null;
}

/**
 * The hour column's rows: `span` days either side of `anchor`'s, each a "no
 * time" row then its hours, never after `now` nor before `earliest`'s day.
 */
export function hourWindow(
  anchor: Date,
  now: Date,
  span: number,
  earliest: Date,
): HourRow[] {
  const rows: HourRow[] = [];
  const first = startOfDay(earliest).getTime();
  const today = startOfDay(now).getTime();
  for (let i = -span; i <= span; i++) {
    const day = addDays(anchor, i);
    if (day.getTime() < first || day.getTime() > today) continue;
    rows.push({ day, at: null });
    for (const at of hoursOfDay(day, now)) rows.push({ day, at });
  }
  return rows;
}

/**
 * Which row shows `value`: its day's "no time" row when `timed` is false,
 * else the hour it falls in (rounded down). -1 when its day isn't in `rows`.
 */
export function hourRowIndex(rows: HourRow[], value: Date, timed: boolean): number {
  let found = -1;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!sameDay(row.day, value)) continue;
    if (!timed) return row.at === null ? i : found;
    if (row.at === null) {
      found = i;
      continue;
    }
    if (row.at.getTime() <= value.getTime()) found = i;
    else break;
  }
  return found;
}

/**
 * What choosing `row` makes the picker's value: its hour, exactly (minutes
 * 0; timed), or for a "no time" row its day at `value`'s time of day (not
 * timed; the time is never written at day precision).
 */
export function pickHourRow(row: HourRow, value: Date): { date: Date; timed: boolean } {
  if (row.at) return { date: new Date(row.at), timed: true };
  return { date: atTimeOf(row.day, value), timed: false };
}

/**
 * Never a moment in the future. A timed value later than `now` becomes the
 * start of now's hour; an untimed one keeps its time of day but moves to
 * today when its day is after today.
 */
export function clampPick(date: Date, timed: boolean, now: Date): Date {
  if (timed) return date.getTime() > now.getTime() ? floorHour(now) : date;
  return startOfDay(date) > startOfDay(now) ? atTimeOf(now, date) : date;
}

/**
 * Whether the user's locale writes times on a 24-hour clock ("21:00" rather
 * than "9 PM").
 */
export function uses24h(locale?: string): boolean {
  const hc = new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hourCycle;
  return hc === "h23" || hc === "h24";
}

/** An hour row's label in the locale's style: "9 PM", or "21:00". */
export function hourLabel(d: Date, locale?: string): string {
  if (uses24h(locale)) {
    return `${String(d.getHours()).padStart(2, "0")}:00`;
  }
  return new Intl.DateTimeFormat(locale, { hour: "numeric" }).format(d);
}

/**
 * A chosen time for the date line: "9 PM" (or "21:00"), with the minutes only
 * when they aren't :00 (an existing log keeps its own minutes).
 */
export function timeLabel(d: Date, locale?: string): string {
  if (d.getMinutes() === 0) return hourLabel(d, locale);
  return new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    minute: "2-digit",
    ...(uses24h(locale) ? { hourCycle: "h23" as const } : {}),
  }).format(d);
}
