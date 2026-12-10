"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellIcon } from "@/components/ui/icons/BellIcon";

/**
 * The bell at the right end of the header (src/lib/notifications): opens
 * /notifications; a small rose dot on it while anything is unread (no
 * number). Asked on every route change (one local query), so the dot goes
 * once /notifications marked everything seen.
 */
export default function NotificationsBell({ className = "" }: { className?: string }) {
  const pathname = usePathname();
  const [unread, setUnread] = useState(false);
  useEffect(() => {
    if (pathname === "/notifications") {
      setUnread(false);
      return;
    }
    let live = true;
    fetch("/api/notifications/unread", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { unread?: boolean } | null) => live && setUnread(!!b?.unread))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [pathname]);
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
