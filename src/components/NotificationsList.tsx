"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import Link from "next/link";
import FollowButton from "@/components/FollowButton";
import { initials } from "@/lib/format";
import { profileHref } from "@/lib/routes";
import type { NotificationItem } from "@/lib/notifications/server";

/**
 * Activity → You: your notifications, newest first (someone followed you,
 * someone liked your note), through a kind switch so replies can join
 * later. Opening it marks everything seen (the home's dot goes); rows that
 * were new on arrival keep a small dot for this visit. 30 a page.
 */
export default function NotificationsList({
  initial,
  initialCursor,
  viewer,
}: {
  initial: NotificationItem[];
  initialCursor: string | null;
  viewer: string;
}) {
  const [items, setItems] = useState(initial);
  const [cursor, setCursor] = useState(initialCursor);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  const router = useRouter();

  useEffect(() => {
    setNow(Date.now());
    if (!initial.some((it) => it.unread)) return;
    // Seen: keepalive, so leaving at once still clears the dot; then drop
    // the router's cached pages (the home with its dot).
    void fetch("/api/notifications/seen", { method: "POST", keepalive: true })
      .then(() => router.refresh())
      .catch(() => {});
    // Once per visit, by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function more() {
    if (!cursor) return;
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/notifications?cursor=${encodeURIComponent(cursor)}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { items?: NotificationItem[]; cursor?: string };
      setItems((have) => [...have, ...(body.items ?? [])]);
      setCursor(body.cursor ?? null);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  if (items.length === 0) {
    return <p className="text-sm text-gray-500">Nothing yet. New followers and likes on your notes show up here.</p>;
  }

  return (
    <>
      <ul className="divide-y divide-gray-800/70" data-notifications>
        {items.map((it) => (
          <li key={it.key} className="flex min-h-14 items-center gap-3 py-2" data-notification={it.kind}>
            <Link href={profileHref(it.actor.handle ?? it.actor.did)} prefetch={false} className="shrink-0" aria-label={it.actor.name}>
              <span className="relative inline-flex h-9 w-9 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-sm font-semibold text-gray-300">
                {it.actor.avatar ? (
                  <Image src={it.actor.avatar} alt="" fill sizes="36px" className="object-cover" />
                ) : (
                  <span aria-hidden>{initials(it.actor.name).slice(0, 1)}</span>
                )}
              </span>
            </Link>
            <div className="min-w-0 flex-1 text-sm leading-snug text-gray-400">
              <Line it={it} />
              {now !== null && (
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-gray-500">
                  {when(it.createdMs, now)}
                  {it.unread && <span aria-label="New" className="inline-block h-1.5 w-1.5 rounded-full bg-rose-400" />}
                </span>
              )}
            </div>
            {it.kind === "follow" && (
              <div className="shrink-0">
                <FollowButton
                  subject={it.actor.did}
                  viewer={viewer}
                  initialFollowing={it.following}
                  followsYou
                  name={it.actor.name}
                  align="end"
                />
              </div>
            )}
          </li>
        ))}
      </ul>
      {cursor && (
        <div className="mt-6">
          <button
            type="button"
            onClick={() => void more()}
            disabled={loading}
            className="flex min-h-11 w-full items-center justify-center rounded-full border border-gray-800 bg-surface text-sm font-medium text-gray-200 transition-colors hover:bg-gray-800 disabled:opacity-60"
          >
            {loading ? "Loading…" : "Load more"}
          </button>
          {failed && <p role="status" className="mt-3 text-center text-sm text-gray-500">Couldn’t load more. Try again.</p>}
        </div>
      )}
    </>
  );
}

function Line({ it }: { it: NotificationItem }) {
  const who = (
    <Link href={profileHref(it.actor.handle ?? it.actor.did)} prefetch={false} className="font-medium text-gray-100 hover:text-white">
      {it.actor.name}
    </Link>
  );
  switch (it.kind) {
    case "follow":
      return <p>{who} followed you</p>;
    case "like":
      return (
        <p>
          {who} liked your note
          {it.what && (
            <>
              {" on "}
              {it.href ? (
                <Link href={it.href} prefetch={false} className="text-gray-200 hover:text-white">
                  {it.what}
                </Link>
              ) : (
                it.what
              )}
            </>
          )}
        </p>
      );
  }
}

/** "now", "5m", "3h" today-ish; then "Dec 7" (and the year when it isn't this one). */
function when(ms: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - ms) / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)}h`;
  const d = new Date(ms);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}),
  });
}
