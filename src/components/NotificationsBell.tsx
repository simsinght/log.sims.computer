"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellIcon } from "@/components/ui/icons/BellIcon";
import { BELL_ASK_EVENT, BELL_MIN_GAP_MS, publishNotifyState } from "@/lib/client/notifyStamp";

/**
 * The bell at the right end of the header (src/lib/notifications): opens
 * /notifications; a small rose dot on it while anything is unread (no
 * number). Asked (one local query) on every route change, and when the
 * app comes back to the foreground (visibilitychange / pageshow / focus; at
 * most every BELL_MIN_GAP_MS): a resumed PWA has no route change, so that
 * is how it learns of anything new. The dot goes once /notifications
 * marked everything seen. Each answer is published
 * (lib/client/notifyStamp), so the home can refresh what it shows when
 * the viewer's notifications moved since it rendered.
 */
export default function NotificationsBell({ className = "" }: { className?: string }) {
  const pathname = usePathname();
  const [unread, setUnread] = useState(false);
  const askedAt = useRef(0);
  const onNotifications = pathname === "/notifications";
  useEffect(() => {
    if (onNotifications) setUnread(false);
    let live = true;
    const ask = (force: boolean) => {
      if (document.visibilityState === "hidden") return;
      const t = Date.now();
      if (!force && t - askedAt.current < BELL_MIN_GAP_MS) return;
      askedAt.current = t;
      fetch("/api/notifications/unread", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((b: { unread?: boolean; stamp?: string; at?: number } | null) => {
          if (!live || !b) return;
          // On /notifications the page marks everything seen: no dot there.
          setUnread(!onNotifications && !!b.unread);
          publishNotifyState({ unread: !!b.unread, stamp: typeof b.stamp === "string" ? b.stamp : "", at: typeof b.at === "number" ? b.at : 0 });
        })
        .catch(() => {});
    };
    if (!onNotifications) ask(true);
    const onShow = () => ask(false);
    // The home's pull to refresh: the viewer asked, so now.
    const onAsk = () => ask(true);
    window.addEventListener(BELL_ASK_EVENT, onAsk);
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("pageshow", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      live = false;
      window.removeEventListener(BELL_ASK_EVENT, onAsk);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [onNotifications, pathname]);
  return (
    <Link
      href="/notifications"
      prefetch={false}
      aria-label={unread ? "Notifications, new" : "Notifications"}
      className={`relative h-11 w-11 items-center justify-center text-gray-300 transition-colors hover:text-white ${className}`}
      data-notifications-bell={unread ? "unread" : "read"}
    >
      <BellIcon className="h-[22px] w-[22px]" />
      {unread && (
        <span aria-hidden className="absolute right-[11px] top-[10px] h-2 w-2 rounded-full bg-rose-400 ring-2 ring-background" data-unread-dot />
      )}
    </Link>
  );
}
