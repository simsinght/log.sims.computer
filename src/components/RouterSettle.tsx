"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

// When to nudge after a refresh or a back/forward (ms): the new payload is
// usually in within the first few, a slow server within the last.
const NUDGES_MS = [50, 200, 600, 1_500, 3_000, 6_000];
// How long a back/forward keeps trying to put the scroll back (the page may
// be fetched again and grow to its old height only when its parts stream in).
const RESTORE_MS = 4_000;

// The next back/forward lands on a page that is stale (see refreshOnReturn).
let staleOnReturn = false;

/**
 * The page the user goes back to next shows something just changed (a note
 * deleted on its own page): refresh it in place once it is back on screen.
 * Going back first and refreshing after keeps that page's cached copy, and
 * so its scroll, until the fresh one replaces it.
 */
export function refreshOnReturn(): void {
  staleOnReturn = true;
}

// Scroll positions by URL (path + query), recorded while the user is on the
// page; this tab, memory only.
const positions = new Map<string, number>();

/** Where the page at `url` was last scrolled to in this tab (PagePush's pop puts it back before the slide). */
export function savedScroll(url: string): number {
  return positions.get(url) ?? 0;
}

function here(): string {
  return window.location.pathname + window.location.search;
}

/**
 * Makes a page that is rendered again in place actually show it, and keeps
 * the scroll on back/forward.
 *
 * 1. router.refresh() (every write, so the client router cache drops stale
 *    pages; docs/client.md "Client reuse") and going back to a page
 *    whose payload is fetched again both render the page anew inside a
 *    transition. With the React build this Next ships (19.2 canary), that
 *    transition can suspend on a streamed chunk (a page's Notes sections, a
 *    promise prop) and never be woken when the chunk arrives: the root keeps
 *    the lane suspended with no ping, so the screen keeps the old rows (the
 *    note just edited) until some unrelated state update — a scroll, a tap —
 *    makes React try again. Production builds only; dev doesn't show it.
 *    Any update clears a root's suspended lanes, so this component makes a
 *    tiny one of its own a few times after each refresh and each
 *    back/forward; React then retries the waiting render, which by then has
 *    its data. Nothing re-renders but this component (it renders nothing).
 *
 * 2. A page whose cached copy was dropped (any refresh drops every other
 *    page's) is fetched again on back/forward and shows its loading
 *    skeleton first, so the browser puts the scroll back on a short page
 *    and it lands at the top. Each page's last scroll position (by URL,
 *    this tab, memory only) is put back once the page is tall enough again,
 *    unless the user scrolls or taps first.
 */
export default function RouterSettle() {
  const router = useRouter();
  const [, setTick] = useState(0);

  useEffect(() => {
    let timers: number[] = [];
    const nudge = () => {
      for (const t of timers) window.clearTimeout(t);
      timers = NUDGES_MS.map((ms) => window.setTimeout(() => setTick((n) => n + 1), ms));
    };

    // Every router.refresh() in the app goes through this one instance.
    const r = router as typeof router & { refresh: () => void };
    const original = r.refresh;
    r.refresh = () => {
      original();
      nudge();
    };

    let restoring = 0;
    let frame = 0;
    const record = () => {
      frame = 0;
      if (!restoring) positions.set(here(), window.scrollY);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(record);
    };
    const stopRestore = () => {
      if (restoring) cancelAnimationFrame(restoring);
      restoring = 0;
    };
    const restore = (y: number) => {
      stopRestore();
      const until = performance.now() + RESTORE_MS;
      let settled = 0;
      const step = () => {
        const max = document.documentElement.scrollHeight - window.innerHeight;
        if (max >= y - 2 && Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y);
        settled = Math.abs(window.scrollY - y) <= 2 ? settled + 1 : 0;
        // Held for a while (the page may still grow and shift), then let go.
        if (settled > 30 || performance.now() > until) {
          restoring = 0;
          return;
        }
        restoring = requestAnimationFrame(step);
      };
      restoring = requestAnimationFrame(step);
    };

    const onPopState = () => {
      nudge();
      const y = positions.get(here());
      if (y && y > 0) restore(y);
      if (staleOnReturn) {
        staleOnReturn = false;
        // After the router has put the cached page back.
        window.setTimeout(() => r.refresh(), 0);
      }
    };

    window.addEventListener("popstate", onPopState);
    window.addEventListener("scroll", onScroll, { passive: true });
    // The user takes over: stop putting the scroll back.
    window.addEventListener("touchstart", stopRestore, { passive: true });
    window.addEventListener("wheel", stopRestore, { passive: true });
    window.addEventListener("keydown", stopRestore);
    return () => {
      r.refresh = original;
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("touchstart", stopRestore);
      window.removeEventListener("wheel", stopRestore);
      window.removeEventListener("keydown", stopRestore);
      stopRestore();
      if (frame) cancelAnimationFrame(frame);
      for (const t of timers) window.clearTimeout(t);
    };
  }, [router]);

  return null;
}
