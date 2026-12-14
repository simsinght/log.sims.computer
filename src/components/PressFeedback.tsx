"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// How long a finger has to rest on a link before its page's loading skeleton
// is fetched: long enough that a touch which turns into a scroll (it moves
// within the first few frames) fetches nothing, short enough to start well
// before the click of an ordinary tap (~100ms after touch-down).
const PREFETCH_HOLD_MS = 50;
// A pending link gives up its look after this long, whatever happened.
const PENDING_MAX_MS = 10_000;

// An in-app link a plain click would navigate to (not the page it is on).
function navLink(target: EventTarget | null): HTMLAnchorElement | null {
  const a = target instanceof Element ? target.closest("a[href]") : null;
  if (!(a instanceof HTMLAnchorElement)) return null;
  if (a.target && a.target !== "_self") return null;
  if (a.hasAttribute("download") || a.origin !== location.origin) return null;
  if (a.pathname + a.search === location.pathname + location.search) return null;
  return a;
}

/**
 * The app's press feedback (the CSS is in globals.css, "Press feedback"):
 *
 * - iOS applies :active only when something listens for touchstart; one
 *   passive listener on the document turns it on everywhere, from the
 *   moment of touch-down, without delaying a tap or a scroll (Safari drops
 *   :active as soon as the touch becomes a scroll).
 * - A tapped in-app link stays "pending" (data-pending: the same dim as a
 *   press) until the address changes, so the thing tapped keeps answering
 *   while the next page is fetched.
 * - A finger resting on a link starts fetching that page's loading skeleton
 *   (router.prefetch, Next's "auto" kind: up to the page's loading.tsx), so
 *   the skeleton is in sooner after the click. Links are prefetch={false}
 *   app-wide (src/lib/routes.ts), so nothing else does this.
 */
export default function PressFeedback() {
  const router = useRouter();
  useEffect(() => {
    let hold: number | undefined;
    let pending: HTMLAnchorElement | null = null;
    let pendingFrom = "";
    let pendingAt = 0;
    let frame = 0;

    const clearPending = () => {
      pending?.removeAttribute("data-pending");
      pending = null;
      cancelAnimationFrame(frame);
    };
    // Watch the address while a link is pending (no hook sees every change).
    const watch = () => {
      if (!pending) return;
      if (location.href !== pendingFrom || !pending.isConnected || Date.now() - pendingAt > PENDING_MAX_MS) {
        clearPending();
        return;
      }
      frame = requestAnimationFrame(watch);
    };

    const onTouchStart = (e: TouchEvent) => {
      window.clearTimeout(hold);
      if (e.touches.length !== 1) return;
      const a = navLink(e.target);
      if (!a) return;
      const href = a.pathname + a.search;
      hold = window.setTimeout(() => {
        // "auto": the loading skeleton of a dynamic page, as a Link in view would.
        router.prefetch(href, { kind: "auto" } as unknown as Parameters<typeof router.prefetch>[1]);
      }, PREFETCH_HOLD_MS);
    };
    const cancelHold = () => window.clearTimeout(hold);
    // Two phases. Capture (before Link's own handler, which always cancels
    // the default) decides whether this is a plain in-app link click; the
    // window bubble listener then marks it, so a click that something
    // stopped on the way (the Discover poster menu swallows the click that
    // ends its hold) is no navigation and leaves nothing pending.
    let candidate: { e: MouseEvent; a: HTMLAnchorElement; from: string } | null = null;
    const onClick = (e: MouseEvent) => {
      candidate = null;
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = navLink(e.target);
      if (!a) return;
      candidate = { e, a, from: location.href };
    };
    const onClickArrived = (e: MouseEvent) => {
      const c = candidate;
      candidate = null;
      if (!c || c.e !== e) return;
      const a = c.a;
      clearPending();
      pending = a;
      pendingFrom = c.from;
      pendingAt = Date.now();
      a.setAttribute("data-pending", "");
      frame = requestAnimationFrame(watch);
    };

    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchmove", cancelHold, { passive: true });
    document.addEventListener("touchend", cancelHold, { passive: true });
    document.addEventListener("touchcancel", cancelHold, { passive: true });
    // Capture: runs before Link's own handler, whatever it then does.
    document.addEventListener("click", onClick, true);
    window.addEventListener("click", onClickArrived);
    window.addEventListener("pageshow", clearPending);
    return () => {
      window.clearTimeout(hold);
      clearPending();
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchmove", cancelHold);
      document.removeEventListener("touchend", cancelHold);
      document.removeEventListener("touchcancel", cancelHold);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("click", onClickArrived);
      window.removeEventListener("pageshow", clearPending);
    };
  }, [router]);
  return null;
}
