"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { NOTIFY_EVENT, lastNotifyState, refreshWouldDisturb, type NotifyState } from "@/lib/client/notifyStamp";

/** The mount-time look at the bell's last answer waits this long (once), past the navigation that showed the page. */
const MOUNT_CHECK_MS = 300;

/**
 * Keeps the home's server-rendered rows (Activity and its "Follows you"
 * tiles in particular) in step with what the bell knows, at the cost of at
 * most one page-data request per change in the viewer's notifications.
 * `stamp` is the notifications stamp the page was rendered with and
 * `renderedAt` the server time it was read (before the rows). When the bell
 * (NotificationsBell, via lib/client/notifyStamp) reports an answer read
 * AFTER the page and carrying a different stamp, something changed since
 * the page was rendered: its server data is refreshed once (router.refresh:
 * same page, scroll and client state kept). That includes a home shown
 * again from the client router cache. An answer older than the page never
 * triggers anything. Otherwise the home may be up to staleTimes (300 s)
 * old, by choice. No timers or polling: never while a modal sheet or dialog
 * is open or the viewer is typing (refreshWouldDisturb); then it looks again
 * on the viewer's next pointerup, keyup or focusout. Renders nothing.
 */
export default function HomeFreshness({ stamp, renderedAt }: { stamp: string; renderedAt: number }) {
  const router = useRouter();
  const page = useRef({ stamp, renderedAt });
  page.current = { stamp, renderedAt };
  // The stamp a refresh was asked for, and the render it was asked from: a
  // refresh the router dropped (asked right as Back restores a cached
  // home) leaves the render unchanged, so the next answer may ask again.
  const asked = useRef<{ stamp: string; from: number; at: number } | null>(null);

  useEffect(() => {
    let blocked = false;
    const disarm = () => {
      blocked = false;
      document.removeEventListener("pointerup", retry, true);
      document.removeEventListener("keyup", retry, true);
      document.removeEventListener("focusout", retry, true);
    };
    function retry() {
      // After the event has done its work (a sheet closing, focus moving).
      queueMicrotask(() => onState(lastNotifyState()));
    }
    const onState = (s: NotifyState | null) => {
      const p = page.current;
      if (!s || !s.stamp || !p.stamp || s.stamp === p.stamp || s.at <= p.renderedAt) return;
      // Already asked for this stamp from an earlier render: that refresh
      // landed (this render is newer than the answer, or the check above
      // stopped it). Asked from THIS render and still here: the router
      // dropped it, and a LATER bell answer asks again (a dropped refresh
      // sent nothing).
      const a = asked.current;
      if (a && a.stamp === s.stamp && (a.from !== p.renderedAt || s.at <= a.at)) return;
      if (refreshWouldDisturb(document)) {
        if (!blocked) {
          blocked = true;
          document.addEventListener("pointerup", retry, true);
          document.addEventListener("keyup", retry, true);
          document.addEventListener("focusout", retry, true);
        }
        return;
      }
      disarm();
      asked.current = { stamp: s.stamp, from: p.renderedAt, at: s.at };
      router.refresh();
    };
    const onEvent = (e: Event) => onState((e as CustomEvent<NotifyState>).detail);
    // The bell may have answered before this mounted (a cached home shown
    // again by Back or a link): one look once the navigation has settled.
    const mountCheck = setTimeout(() => onState(lastNotifyState()), MOUNT_CHECK_MS);
    window.addEventListener(NOTIFY_EVENT, onEvent);
    return () => {
      window.removeEventListener(NOTIFY_EVENT, onEvent);
      clearTimeout(mountCheck);
      disarm();
    };
  }, [router]);

  return null;
}
