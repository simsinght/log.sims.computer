"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { NOTIFY_EVENT, lastNotifyState, refreshWouldDisturb, type NotifyState } from "@/lib/client/notifyStamp";
import { createHomeClock, earlyDocumentSavedAt, homeIsStale } from "@/lib/client/homeAge";

/** The mount-time look at the bell's last answer waits this long (once), past the navigation that showed the page. */
const MOUNT_CHECK_MS = 300;
/** A refresh asked from a render that is still on screen after this long was dropped by the router: it may be asked again. */
const ASK_AGAIN_MS = 10_000;
/** A home rendered while the account's sources were first being read refreshes itself once, this long after (a typical read takes 0.2-6 s). */
export const SOURCES_PENDING_REFRESH_MS = 3500;

// Client-side only (used in effects): when each render's data was current.
const clock = createHomeClock();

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
 * old, by choice.
 *
 * Two more reasons for the same single refresh: the app comes back to the
 * foreground with a home more than HOME_REFRESH_MS (5 min) old; or the
 * service worker opened the home from its saved copy and its background
 * request found a newer one (the worker's "tvlog:home-fresh", asked for
 * with "home-hello"; "tvlog:home-reload" when the copy is no longer this
 * visitor's home: signed out, or another account). And once, about
 * SOURCES_PENDING_REFRESH_MS after a render that says the account's other
 * sources (its Popfeed shelves) are still being read for the first time
 * (`sourcesPending`, src/lib/sources/read.ts popfeedFirstSnapshotPending):
 * one timer, at most one refresh per mounted page whatever the refreshed
 * render says. No other timers or polling:
 * never while a modal sheet or dialog is open or the viewer is typing
 * (refreshWouldDisturb); then it looks again on the viewer's next
 * pointerup, keyup or focusout. Renders nothing.
 */
export default function HomeFreshness({
  stamp,
  renderedAt,
  sourcesPending = false,
}: {
  stamp: string;
  renderedAt: number;
  sourcesPending?: boolean;
}) {
  const router = useRouter();
  const page = useRef({ stamp, renderedAt });
  page.current = { stamp, renderedAt };
  // The stamp a refresh was asked for, and the render it was asked from: a
  // refresh the router dropped (asked right as Back restores a cached
  // home) leaves the render unchanged, so the next answer may ask again.
  const asked = useRef<{ stamp: string; from: number; at: number } | null>(null);
  // The render the last refresh (any reason) was asked from, and when.
  const refreshed = useRef<{ from: number; at: number } | null>(null);
  // The pending-sources refresh: its timer has fired (once per mount), and
  // the check that runs it (set by the effect below).
  const pendingFired = useRef(false);
  const pendingCheck = useRef<(() => void) | null>(null);

  // Note when this render's data was current (an early copy: when saved).
  useEffect(() => {
    clock.seenAt(renderedAt, earlyDocumentSavedAt());
  }, [renderedAt]);

  useEffect(() => {
    let blocked = false;
    let ageDue = false; // back in the foreground: refresh if old
    let freshReady = false; // the worker found a newer home
    let pendingDue = false; // the account's sources should have been read by now
    const disarm = () => {
      blocked = false;
      document.removeEventListener("pointerup", retry, true);
      document.removeEventListener("keyup", retry, true);
      document.removeEventListener("focusout", retry, true);
    };
    function retry() {
      // After the event has done its work (a sheet closing, focus moving).
      queueMicrotask(check);
    }
    const bellWants = (s: NotifyState | null): boolean => {
      const p = page.current;
      if (!s || !s.stamp || !p.stamp || s.stamp === p.stamp || s.at <= p.renderedAt) return false;
      // Already asked for this stamp from an earlier render: that refresh
      // landed (this render is newer than the answer, or the check above
      // stopped it). Asked from THIS render and still here: the router
      // dropped it, and a LATER bell answer asks again (a dropped refresh
      // sent nothing).
      const a = asked.current;
      return !(a && a.stamp === s.stamp && (a.from !== p.renderedAt || s.at <= a.at));
    };
    function check() {
      const p = page.current;
      const s = lastNotifyState();
      const bell = bellWants(s);
      const now = Date.now();
      const r = refreshed.current;
      const justAsked = !!r && r.from === p.renderedAt && now - r.at < ASK_AGAIN_MS;
      const old = ageDue && homeIsStale(clock.seenAt(p.renderedAt, earlyDocumentSavedAt()), now);
      const other = (old || freshReady || pendingDue) && !justAsked;
      if (!bell && !other) {
        ageDue = false;
        freshReady = false;
        pendingDue = false;
        return;
      }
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
      ageDue = false;
      freshReady = false;
      pendingDue = false;
      if (bell && s) asked.current = { stamp: s.stamp, from: p.renderedAt, at: s.at };
      refreshed.current = { from: p.renderedAt, at: now };
      router.refresh();
    }
    pendingCheck.current = () => {
      pendingDue = true;
      check();
    };
    const onEvent = () => check();
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      ageDue = true;
      check();
    };
    const sw = "serviceWorker" in navigator ? navigator.serviceWorker : null;
    const onWorker = (e: MessageEvent) => {
      const type = (e.data as { type?: string } | null)?.type;
      if (type === "tvlog:home-fresh") {
        freshReady = true;
        check();
      } else if (type === "tvlog:home-reload") {
        window.location.reload();
      }
    };
    // The bell may have answered before this mounted (a cached home shown
    // again by Back or a link): one look once the navigation has settled.
    const mountCheck = setTimeout(check, MOUNT_CHECK_MS);
    window.addEventListener(NOTIFY_EVENT, onEvent);
    document.addEventListener("visibilitychange", onVisible);
    if (sw) {
      sw.addEventListener("message", onWorker);
      sw.startMessages?.();
      sw.controller?.postMessage({ type: "home-hello" });
    }
    return () => {
      window.removeEventListener(NOTIFY_EVENT, onEvent);
      document.removeEventListener("visibilitychange", onVisible);
      sw?.removeEventListener("message", onWorker);
      clearTimeout(mountCheck);
      pendingCheck.current = null;
      disarm();
    };
  }, [router]);

  // Sources pending: one refresh, once, a few seconds on (never again on
  // this mount, so a render that still says pending can't loop).
  useEffect(() => {
    if (!sourcesPending || pendingFired.current) return;
    const t = setTimeout(() => {
      pendingFired.current = true;
      pendingCheck.current?.();
    }, SOURCES_PENDING_REFRESH_MS);
    return () => clearTimeout(t);
  }, [sourcesPending]);

  return null;
}
