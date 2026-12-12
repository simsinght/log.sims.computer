"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  HOME_HIDDEN_REFRESH_MS,
  NOTIFY_EVENT,
  lastNotifyState,
  refreshWouldDisturb,
  type NotifyState,
} from "@/lib/client/notifyStamp";

/** While a refresh waits for a sheet to close or typing to stop, look again this often. */
const RETRY_MS = 3_000;
/**
 * A refresh asked for right as a navigation commits (a cached home shown
 * again by Back) can be dropped by the router: if the page still shows
 * the same stamp this long after, it is asked once more.
 */
const CONFIRM_MS = 4_000;
/** The mount-time check waits this long, past the navigation that showed the page. */
const MOUNT_CHECK_MS = 300;

/**
 * Keeps the home's server-rendered rows (Activity, its "Follows you" tiles,
 * Discover, Next up) in step with what the bell knows, without a reload.
 * The home is served from the client router cache (staleTimes 300 s, and
 * always on back/forward) and a resumed PWA reloads nothing, so it could
 * show a follow the bell already announces as missing. Renders nothing.
 *
 *  - `stamp` is the viewer's notifications stamp the page was rendered
 *    with (read before its rows). When the bell (NotificationsBell, via
 *    lib/client/notifyStamp) sees a different one, the page's server data is
 *    refreshed (router.refresh: same page, scroll and client state kept).
 *  - Back in the foreground after HOME_HIDDEN_REFRESH_MS or more hidden,
 *    it is refreshed too.
 *
 * Never while a modal sheet or dialog is open or the viewer is typing
 * (refreshWouldDisturb): it waits, looking again every RETRY_MS.
 */
export default function HomeFreshness({ stamp }: { stamp: string }) {
  const router = useRouter();
  const rendered = useRef(stamp);
  const asked = useRef(stamp);
  const pending = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  rendered.current = stamp;

  useEffect(() => {
    let confirm: ReturnType<typeof setTimeout> | null = null;
    let retried = false;
    const run = () => {
      timer.current = null;
      if (!pending.current || document.visibilityState === "hidden") return;
      if (refreshWouldDisturb(document)) {
        timer.current = setTimeout(run, RETRY_MS);
        return;
      }
      pending.current = false;
      const before = rendered.current;
      router.refresh();
      if (confirm) clearTimeout(confirm);
      confirm = setTimeout(() => {
        confirm = null;
        if (rendered.current !== before || retried) return;
        retried = true;
        asked.current = before;
        onState(lastNotifyState());
      }, CONFIRM_MS);
    };
    const want = () => {
      pending.current = true;
      if (!timer.current) timer.current = setTimeout(run, 0);
    };
    const onState = (s: NotifyState | null) => {
      if (!s) return;
      // Not what the page shows, and not already asked for (an unknown
      // stamp, "", never triggers).
      if (s.stamp && rendered.current && s.stamp !== rendered.current && s.stamp !== asked.current) {
        asked.current = s.stamp;
        want();
      }
    };
    const onEvent = (e: Event) => onState((e as CustomEvent<NotifyState>).detail);
    let hiddenAt: number | null = document.visibilityState === "hidden" ? Date.now() : null;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt !== null && Date.now() - hiddenAt >= HOME_HIDDEN_REFRESH_MS) {
        want();
      }
      hiddenAt = null;
      if (pending.current && !timer.current) timer.current = setTimeout(run, 0);
    };
    // A bfcache restore (pageshow persisted) is a return too.
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) want();
    };
    // The bell may have answered before this mounted (a cached home shown
    // again by Back or a link): checked once the navigation has settled.
    const mountCheck = setTimeout(() => onState(lastNotifyState()), MOUNT_CHECK_MS);
    window.addEventListener(NOTIFY_EVENT, onEvent);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener(NOTIFY_EVENT, onEvent);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onPageShow);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      clearTimeout(mountCheck);
      if (confirm) clearTimeout(confirm);
    };
  }, [router]);

  return null;
}
