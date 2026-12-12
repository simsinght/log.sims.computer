/**
 * The log sheet's Date row value: what the sheet will write, in a few words.
 *
 *   now                      -> "Now"
 *   no date (Year "Unknown") -> "Unknown"
 *   year                     -> "2024"
 *   month                    -> "September 2024"
 *   day                      -> "Today" / "Yesterday" / "Sun, Sep 8" (this
 *                               year) / "Sun, Sep 8, 2024"
 *   exact (Time)             -> the day as above · "9 PM" (with minutes when
 *                               they aren't :00, e.g. an edited "Now" log)
 *
 * Pure (no React, no DOM); local time is the runtime's timezone.
 */
import type { WatchPrecision } from "@/lib/watchDate";
import { timeLabel } from "@/lib/wheelHour";

export type DateRowValue =
  | { now: true }
  | {
      now?: false;
      date: Date;
      precision: "exact" | WatchPrecision;
      // Year precision with the wheel on "Unknown": watched, date unknown.
      undated?: boolean;
    };

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function dayLabel(d: Date, today: Date): string {
  if (sameDay(d, today)) return "Today";
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (sameDay(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

export function dateRowLabel(v: DateRowValue, today: Date, locale?: string): string {
  if (v.now) return "Now";
  const { date, precision, undated } = v;
  if (precision === "year") return undated ? "Unknown" : String(date.getFullYear());
  if (precision === "month") {
    return date.toLocaleDateString("en-US", { month: "long", year: "numeric" });
  }
  const day = dayLabel(date, today);
  return precision === "exact" ? `${day} · ${timeLabel(date, locale)}` : day;
}
