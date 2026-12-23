/**
 * How precisely a log's date is known (at.stim.tv.log#watchedAtPrecision),
 * and the one place a log's date is turned into words.
 *
 * Record rules (docs/records.md):
 *  - no watchedAtPrecision: watchedAt is an exact instant, or, when watchedAt
 *    is absent too, the date is unknown;
 *  - "day" / "month" / "year": watchedAt is the START of that period in the
 *    logger's local time (00:00 of the day, the 1st of the month, Jan 1),
 *    written as a normal ISO instant (UTC, like every other watchedAt the app
 *    writes); only the stated part is meaningful.
 * Readers treat a precision they don't know as exact, and a precision on a
 * log without a parseable watchedAt as nothing (the log is undated).
 *
 * Pure: no React, no DOM. Formatting uses the viewer's local timezone, like
 * every other date in the app, so callers run it only after mount.
 */

export const WATCH_PRECISIONS = ["year", "month", "day"] as const;
export type WatchPrecision = (typeof WATCH_PRECISIONS)[number];

/** What a log says about when it was watched: the record's two fields. */
export interface WatchWhen {
  // "" when the log has none (watched, date unknown).
  watchedAt: string;
  // Absent: exact (or undated, with watchedAt "").
  watchedAtPrecision?: WatchPrecision;
}

export function isWatchPrecision(v: unknown): v is WatchPrecision {
  return typeof v === "string" && (WATCH_PRECISIONS as readonly string[]).includes(v);
}

/**
 * A record's precision as readers take it: undefined (exact) for an absent or
 * unknown value, and for any value when watchedAt doesn't parse (undated).
 */
export function readPrecision(raw: unknown, watchedAt: unknown): WatchPrecision | undefined {
  if (typeof watchedAt !== "string" || Number.isNaN(Date.parse(watchedAt))) return undefined;
  return isWatchPrecision(raw) ? raw : undefined;
}

/**
 * A record value's precision as a spreadable field: `{ watchedAtPrecision }`
 * when readPrecision finds one, else `{}` (so exact logs carry no key).
 */
export function withPrecision(v: Record<string, unknown>): { watchedAtPrecision?: WatchPrecision } {
  const p = readPrecision(v.watchedAtPrecision, v.watchedAt);
  return p ? { watchedAtPrecision: p } : {};
}

/**
 * Writes a log's date into a record value, the two fields as one value:
 * `undefined` leaves both as they are, `null` removes both (watched, date
 * unknown), a watchedAt sets it with `precision` or, without one, as exact
 * (removing any precision). A precision is never written without watchedAt.
 * Used by createWatch / createWatches (records.ts) and PUT /api/log/watch.
 */
export function setWhen(
  record: Record<string, unknown>,
  watchedAt: string | null | undefined,
  precision?: WatchPrecision | null,
): void {
  if (watchedAt === undefined) return;
  if (watchedAt === null || watchedAt === "") {
    delete record.watchedAt;
    delete record.watchedAtPrecision;
    return;
  }
  record.watchedAt = watchedAt;
  if (precision) record.watchedAtPrecision = precision;
  else delete record.watchedAtPrecision;
}

/**
 * Whether a log's time can place it more finely than a day-or-better
 * timeline needs: exact and day-precision logs can; month- and year-precision
 * ones (like undated ones) time nothing — no pace, binge, "as it aired",
 * "recently watched" or "3h ago".
 */
export function isTimed(w: WatchWhen): boolean {
  if (!w.watchedAt || Number.isNaN(Date.parse(w.watchedAt))) return false;
  return w.watchedAtPrecision !== "month" && w.watchedAtPrecision !== "year";
}

/** The start of `d`'s day / month / year, local time. */
export function periodStart(d: Date, p: WatchPrecision): Date {
  if (p === "year") return new Date(d.getFullYear(), 0, 1);
  if (p === "month") return new Date(d.getFullYear(), d.getMonth(), 1);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * The record fields for a date picked at `precision` ("exact" or a coarse
 * one): watchedAt as an ISO instant (the period's local start when coarse),
 * plus watchedAtPrecision when coarse.
 */
export function toWatchWhen(
  d: Date,
  precision: "exact" | WatchPrecision,
): { watchedAt: string; watchedAtPrecision?: WatchPrecision } {
  if (precision === "exact") return { watchedAt: d.toISOString() };
  return { watchedAt: periodStart(d, precision).toISOString(), watchedAtPrecision: precision };
}

const MONTH_YEAR: Intl.DateTimeFormatOptions = { month: "short", year: "numeric" };

/**
 * A log's date in words, showing only what is known:
 *   year  -> "2019"
 *   month -> "Mar 2019"
 *   day   -> `date(d)` (the context's date-only style; default "Mar 5, 2019")
 *   exact -> `exact(d)` (the context's usual style, often with a time)
 *   none  -> ""
 * Every stamp of a single log goes through here (History rows, first-watched
 * dates, note meta lines, the log sheet's list, "Recently watched").
 */
export function formatWatchWhen(
  w: WatchWhen,
  exact: (d: Date) => string,
  date: (d: Date) => string = defaultDate,
): string {
  const t = w.watchedAt ? Date.parse(w.watchedAt) : NaN;
  if (Number.isNaN(t)) return "";
  const d = new Date(t);
  switch (w.watchedAtPrecision) {
    case "year":
      return String(d.getFullYear());
    case "month":
      return d.toLocaleDateString("en-US", MONTH_YEAR);
    case "day":
      return date(d);
    default:
      return exact(d);
  }
}

function defaultDate(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Which of two logs was earlier, by watchedAt; an undated one ("" or
 * unparseable) is earliest. For "first watched" picks.
 */
export function earlierWhen<T extends WatchWhen>(a: T, b: T): T {
  const ta = Date.parse(a.watchedAt);
  const tb = Date.parse(b.watchedAt);
  if (Number.isNaN(ta)) return a;
  if (Number.isNaN(tb)) return b;
  return tb < ta ? b : a;
}

/** `d`'s local calendar day as "YYYY-MM-DD". */
export function localDateKey(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

/**
 * A TMDB air date ("YYYY-MM-DD") as that day's local noon, the date pickers'
 * "Air date" (log sheet and rating sheet): null when it is missing,
 * malformed, not a real day (2025-02-30 doesn't roll over into March), or
 * after the viewer's local today (`now`), so a watch is never dated in the
 * future.
 */
export function airDateNoon(raw: string | null | undefined, now: Date = new Date()): Date | null {
  const m = raw ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw) : null;
  if (!m || !raw) return null;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0, 0);
  if (localDateKey(date) !== raw) return null;
  if (raw > localDateKey(now)) return null;
  return date;
}

// Every zone's offset is within UTC-12..UTC+14, so a period's local start
// is within 14 h before and 12 h after its UTC start.
const MAX_EAST_MS = 14 * 60 * 60 * 1000;

/**
 * The year and month (1-12) a year- or month-precision log was logged in,
 * read the same way on the server and the client, with no timezone: the
 * stored instant is its period's start in the logger's zone (UTC-12 to
 * UTC+14), so 14 h later is always inside that period in UTC (Jan 1 00:00 in
 * Tokyo, 2018-12-31T15:00Z, reads as 2019). It matches the viewer's local
 * reading whenever the viewer is in the logger's zone, and gives the
 * logger's period otherwise. Day precision can't be read this way (a day is
 * shorter than the 26 h the offsets span). null for an unparseable date.
 */
export function coarsePeriod(watchedAt: string): { year: number; month: number } | null {
  const t = Date.parse(watchedAt);
  if (Number.isNaN(t)) return null;
  const d = new Date(t + MAX_EAST_MS);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

/**
 * A year- or month-precision log's period in words, from coarsePeriod (so
 * the same on the server and the client): "2019", or "Mar 2019" ("March
 * 2019" with `month: "long"`). "" for an unparseable date.
 */
export function formatCoarse(watchedAt: string, precision: "year" | "month", month: "short" | "long" = "short"): string {
  const p = coarsePeriod(watchedAt);
  if (!p) return "";
  if (precision === "year") return String(p.year);
  return new Date(Date.UTC(p.year, p.month - 1, 15)).toLocaleDateString("en-US", { month, year: "numeric", timeZone: "UTC" });
}

