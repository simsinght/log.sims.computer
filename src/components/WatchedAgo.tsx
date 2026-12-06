"use client";

import { useEffect, useState } from "react";
import { formatWatchWhen, type WatchPrecision } from "@/lib/watchDate";

function shortDate(d: Date, now: number): string {
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== new Date(now).getFullYear()
      ? { year: "numeric" }
      : {}),
  });
}

function label(iso: string, now: number): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const minutes = Math.max(0, Math.round((now - t) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return shortDate(new Date(t), now);
}

// A log known only to the day: calendar days, never hours.
function dayLabel(d: Date, now: number): string {
  const n = new Date(now);
  const days = Math.round(
    (new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime() -
      new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) /
      86400000,
  );
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days}d ago`;
  return shortDate(d, now);
}

/**
 * "3h ago" / "2d ago" / "Mar 4" for a watch time; a day-precision log says
 * "Today" / "Yesterday" / "2d ago" (month / year: "Mar 2019" / "2019", though
 * "Recently watched" never shows those). Rendered only after mount: it
 * depends on the current time and the viewer's timezone, neither of which
 * the server can match at hydration.
 */
export default function WatchedAgo({
  iso,
  precision,
}: {
  iso: string;
  precision?: WatchPrecision;
}) {
  const [text, setText] = useState("");
  useEffect(() => {
    const now = Date.now();
    setText(
      formatWatchWhen(
        { watchedAt: iso, watchedAtPrecision: precision },
        () => label(iso, now),
        (d) => dayLabel(d, now),
      ),
    );
  }, [iso, precision]);
  return <>{text}</>;
}
