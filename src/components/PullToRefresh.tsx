"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/Spinner";
import { BELL_ASK_EVENT, refreshWouldDisturb } from "@/lib/client/notifyStamp";
import {
  PTR_HOLD_PX,
  PTR_MIN_SPIN_MS,
  PTR_THRESHOLD_PX,
  pullDistance,
  pullIntent,
} from "@/lib/client/pullToRefresh";

/**
 * Pull down at the very top of the home to refresh it (Activity, Next up,
 * the bell): the installed iOS app has no pull-to-refresh of its own. One
 * user-initiated router.refresh() (the home's server data, one request;
 * Discover answers from its per-viewer cache) plus one bell check; nothing
 * automatic, one at a time.
 *
 * The gesture (lib/client/pullToRefresh): only from scrollY 0, only when
 * the first movement is mostly downward (a sideways swipe on the Discover
 * or Activity row, or any upward scroll, is left to the browser), never
 * with a sheet or dialog open or while typing. The content follows the
 * finger with resistance and a small spinner shows under the header;
 * released past PTR_THRESHOLD_PX it refreshes (the spinner stays at least
 * PTR_MIN_SPIN_MS), otherwise it springs back. Reduced motion: no stretch,
 * the spinner only. touchstart/touchend are passive; touchmove is not, as
 * it must stop the page's own rubber band while pulling, and calls
 * preventDefault only then.
 *
 * While on the home, the root's overscroll-behavior-y is `contain`, so a
 * browser tab's own pull-to-refresh (a full reload) doesn't run as well.
 */
export default function PullToRefresh({ children }: { children: ReactNode }) {
  const router = useRouter();
  const content = useRef<HTMLDivElement>(null);
  const indicator = useRef<HTMLDivElement>(null);
  const [spinning, setSpinning] = useState(false);
  const [pending, startTransition] = useTransition();
  const busy = useRef(false);
  const spunSince = useRef(0);

  // Settle once the refreshed page has rendered (and the minimum spin is up).
  useEffect(() => {
    if (!spinning || pending) return;
    const left = Math.max(0, PTR_MIN_SPIN_MS - (Date.now() - spunSince.current));
    const t = setTimeout(() => {
      setSpinning(false);
      busy.current = false;
      paint(0, true);
    }, left);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spinning, pending]);

  function paint(dist: number, animate: boolean) {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const c = content.current;
    const ind = indicator.current;
    if (c) {
      c.style.transition = animate && !reduced ? "transform 200ms ease-out" : "";
      // No transform at rest: a transformed ancestor would re-anchor the
      // page's fixed sheets and floating buttons.
      c.style.transform = !reduced && dist > 0 ? `translate3d(0, ${dist}px, 0)` : "";
    }
    if (ind) {
      ind.style.transition = animate ? "opacity 200ms ease-out" : "";
      ind.style.opacity = String(Math.min(1, dist / PTR_THRESHOLD_PX));
      ind.style.height = `${reduced ? PTR_HOLD_PX : Math.max(dist, 0)}px`;
    }
  }

  useEffect(() => {
    const root = document.documentElement;
    const prev = root.style.overscrollBehaviorY;
    root.style.overscrollBehaviorY = "contain";

    let start: { x: number; y: number } | null = null;
    let mode: "undecided" | "pull" | "none" = "none";
    let dist = 0;

    const onStart = (e: TouchEvent) => {
      mode = "none";
      if (busy.current || e.touches.length !== 1 || window.scrollY > 0 || refreshWouldDisturb(document)) return;
      start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      mode = "undecided";
      dist = 0;
    };
    const onMove = (e: TouchEvent) => {
      if (mode === "none" || !start) return;
      // Already taken by something under the finger: a hold menu's drag to
      // a row (components/HoldMenu) cancels every move once it opens.
      if (e.defaultPrevented && mode === "undecided") {
        mode = "none";
        return;
      }
      const dx = e.touches[0].clientX - start.x;
      const dy = e.touches[0].clientY - start.y;
      if (mode === "undecided") {
        const intent = pullIntent(dx, dy, window.scrollY);
        if (intent === "wait") return;
        mode = intent;
        if (mode === "none") return;
      }
      if (e.cancelable) e.preventDefault();
      dist = pullDistance(dy);
      paint(dist, false);
    };
    const onEnd = () => {
      if (mode !== "pull") {
        mode = "none";
        return;
      }
      mode = "none";
      if (dist >= PTR_THRESHOLD_PX && !busy.current) {
        busy.current = true;
        spunSince.current = Date.now();
        paint(PTR_HOLD_PX, true);
        setSpinning(true);
        window.dispatchEvent(new Event(BELL_ASK_EVENT));
        startTransition(() => router.refresh());
      } else {
        paint(0, true);
      }
      dist = 0;
    };
    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: false });
    window.addEventListener("touchend", onEnd, { passive: true });
    window.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      root.style.overscrollBehaviorY = prev;
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", onEnd);
    };
  }, [router]);

  return (
    <div className="relative">
      <div
        ref={indicator}
        aria-hidden
        data-ptr-indicator={spinning ? "spinning" : "idle"}
        className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-center overflow-hidden"
        style={{ height: 0, opacity: 0 }}
      >
        <Spinner className={`h-5 w-5 text-gray-500 ${spinning ? "" : "[animation-play-state:paused]"}`} />
      </div>
      <div ref={content}>{children}</div>
    </div>
  );
}
