"use client";

import { useEffect, useState } from "react";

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
  const d = new Date(t);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== new Date(now).getFullYear()
      ? { year: "numeric" }
      : {}),
  });
}

/**
 * "3h ago" / "2d ago" / "Mar 4" for a watch time. Rendered only after mount:
 * it depends on the current time and the viewer's timezone, neither of which
 * the server can match at hydration.
 */
export default function WatchedAgo({ iso }: { iso: string }) {
  const [text, setText] = useState("");
  useEffect(() => {
    setText(label(iso, Date.now()));
  }, [iso]);
  return <>{text}</>;
}
