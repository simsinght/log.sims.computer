/**
 * The log sheet's Date row value: what the sheet will write, spelled out.
 *
 *   exact (Time, or a new log's "now") -> "Fri, Dec 11, 2026 · 5:49 PM"
 *                                         (minutes only when not :00)
 *   day                                -> "Fri, Dec 11, 2026"
 *   month                              -> "December 2026"
 *   year                               -> "2026"
 *   no date (Year "Unknown")           -> "Unknown"
 *
 * `weekday: false` drops the weekday (the short form for a narrow row; the
 * year is kept).
 *
 * Pure (no React, no DOM); local time is the runtime's timezone.
 */
import type { WatchPrecision } from "@/lib/watchDate";
import { timeLabel } from "@/lib/wheelHour";

export interface DateRowValue {
  date: Date;
  precision: "exact" | WatchPrecision;
  // Year precision with the wheel on "Unknown": watched, date unknown.
  undated?: boolean;
}

export function dateRowLabel(
  v: DateRowValue,
  opts: { weekday?: boolean; locale?: string } = {},
): string {
  const { date, precision, undated } = v;
  if (precision === "year") return undated ? "Unknown" : String(date.getFullYear());
  if (precision === "month") {
    return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  }
  const day = date.toLocaleDateString("en-US", {
    ...(opts.weekday === false ? {} : { weekday: "short" }),
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return precision === "exact" ? `${day} · ${timeLabel(date, opts.locale)}` : day;
}
