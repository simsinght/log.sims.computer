/**
 * Time dividers for /history (both views): newest first, coarser the further
 * back they go, all in the viewer's local timezone against `now`.
 *
 *   - day:   today and the six days before it ("Today", "Yesterday", "Sun, Nov 29")
 *   - month: the 5 calendar months before that daily window — the current
 *            month's older days count as one ("November", "December 2025")
 *   - range: the rest of the oldest monthly bucket's year ("May – Jan 2025",
 *            or just "January 2025"; none when that bucket was January)
 *   - year:  each earlier calendar year ("2024")
 *
 * Pure (no React, no DOM): callers pass `now` and run it only after mount, as
 * the server can't know the viewer's timezone.
 */

export type BucketKind = "day" | "month" | "range" | "year" | "undated";

export interface TimeBucket {
  /** Stable while `now` is the same day: safe as a React key and for grouping. */
  key: string;
  kind: BucketKind;
  /** Proper case; the heading style uppercases it. */
  label: string;
  /** Start of the bucket (ms since epoch). Buckets never overlap, so higher = newer. */
  order: number;
}

const DAILY_DAYS = 7;
const MONTHLY_BUCKETS = 5;

const monthIndex = (d: Date) => d.getFullYear() * 12 + d.getMonth();
const monthStart = (mi: number) => new Date(Math.floor(mi / 12), mi % 12, 1);
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

function monthName(mi: number, style: "long" | "short"): string {
  return monthStart(mi).toLocaleDateString("en-US", { month: style });
}

/** Whole calendar days from `d`'s day to `now`'s day (DST-safe). */
function daysAgo(d: Date, now: Date): number {
  return Math.round((startOfDay(now).getTime() - startOfDay(d).getTime()) / 86400000);
}

function dayLabel(d: Date, now: Date, ago: number): string {
  if (ago === 0) return "Today";
  if (ago === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

export function timeBucket(d: Date, now: Date): TimeBucket {
  const ago = daysAgo(d, now);
  // A watch stamped in the future (clock skew) files under today.
  if (ago < DAILY_DAYS) {
    const day = ago < 0 ? startOfDay(now) : startOfDay(d);
    return {
      key: `day:${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`,
      kind: "day",
      label: dayLabel(day, now, Math.max(0, ago)),
      order: day.getTime(),
    };
  }

  // The newest monthly bucket is the month of the day just before the window.
  const today = startOfDay(now);
  const beforeWindow = new Date(today.getFullYear(), today.getMonth(), today.getDate() - DAILY_DAYS);
  const newestMonth = monthIndex(beforeWindow);
  const oldestMonth = newestMonth - (MONTHLY_BUCKETS - 1);
  const mi = monthIndex(d);

  if (mi >= oldestMonth) {
    const m = Math.min(mi, newestMonth);
    const year = Math.floor(m / 12);
    return {
      key: `month:${year}-${(m % 12) + 1}`,
      kind: "month",
      label: monthName(m, "long") + (year !== now.getFullYear() ? ` ${year}` : ""),
      order: monthStart(m).getTime(),
    };
  }

  const rangeYear = Math.floor(oldestMonth / 12);
  if (d.getFullYear() === rangeYear) {
    const first = rangeYear * 12; // January
    const last = oldestMonth - 1;
    const yearSuffix = rangeYear !== now.getFullYear() ? ` ${rangeYear}` : "";
    return {
      key: `range:${rangeYear}`,
      kind: "range",
      label:
        last === first
          ? `${monthName(first, "long")}${yearSuffix}`
          : `${monthName(last, "short")} – ${monthName(first, "short")}${yearSuffix}`,
      order: monthStart(first).getTime(),
    };
  }

  const year = d.getFullYear();
  return {
    key: `year:${year}`,
    kind: "year",
    label: String(year),
    order: new Date(year, 0, 1).getTime(),
  };
}

/**
 * A row's right-hand text: the time inside a day bucket ("11:28 PM"), the
 * date elsewhere ("Nov 12", "Nov 12, 2024" for another year).
 */
export function rowStamp(d: Date, bucket: TimeBucket, now: Date): string {
  if (bucket.kind === "day") {
    return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

export interface Bucketed<T> {
  bucket: TimeBucket;
  rows: { item: T; stamp: string }[];
}

// The last group, when the caller asks for one: items with no date.
export const UNDATED_LABEL = "Date unknown";

/**
 * Groups items into buckets, newest bucket first; items keep their given
 * order inside a bucket. Items with no valid date (a log marked "date
 * unknown") are dropped, or, with `undated`, gathered into one last group
 * under that label ("Date unknown") whose rows have no stamp.
 */
export function groupByTimeBucket<T>(
  items: T[],
  dateOf: (item: T) => string,
  now: Date,
  undated?: string,
): Bucketed<T>[] {
  const groups = new Map<string, Bucketed<T>>();
  const rest: Bucketed<T> = {
    bucket: { key: "undated", kind: "undated", label: undated ?? "", order: -Infinity },
    rows: [],
  };
  for (const item of items) {
    const iso = dateOf(item);
    const d = new Date(iso);
    if (!iso || Number.isNaN(d.getTime())) {
      if (undated !== undefined) rest.rows.push({ item, stamp: "" });
      continue;
    }
    const bucket = timeBucket(d, now);
    let g = groups.get(bucket.key);
    if (!g) {
      g = { bucket, rows: [] };
      groups.set(bucket.key, g);
    }
    g.rows.push({ item, stamp: rowStamp(d, bucket, now) });
  }
  const out = [...groups.values()].sort((a, b) => b.bucket.order - a.bucket.order);
  if (rest.rows.length > 0) out.push(rest);
  return out;
}
