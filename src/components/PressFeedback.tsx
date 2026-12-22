"use client";

import { useEffect } from "react";
import { noteNavTap } from "@/components/NavHold";
import { pushOnTap } from "@/components/PagePush";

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
 *   while the next page is fetched; the tap also starts the navigation's
 *   hold (NavHold: no skeleton until the next page is in, up to
 *   NAV_HOLD_MS) and the page push (PagePush's pushOnTap: the slide starts
 *   now and the page joins it when it arrives). Nothing is prefetched: links are prefetch={false}
 *   app-wide (src/lib/routes.ts), and a skeleton fetched ahead would only
 *   show after the hold, so the tap's one request brings the page.
 */
export default function PressFeedback() {
  useEffect(() => {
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

    // Only for iOS to apply :active (see above); it does nothing itself.
    const onTouchStart = () => {};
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
      noteNavTap();
      // The push starts with the tap, the page it brings joins it mid-slide.
      pushOnTap(a.href);
      frame = requestAnimationFrame(watch);
    };

    document.addEventListener("touchstart", onTouchStart, { passive: true });
    // Capture: runs before Link's own handler, whatever it then does.
    document.addEventListener("click", onClick, true);
    window.addEventListener("click", onClickArrived);
    window.addEventListener("pageshow", clearPending);
    return () => {
      clearPending();
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("click", onClickArrived);
      window.removeEventListener("pageshow", clearPending);
    };
  }, []);
  return null;
}
