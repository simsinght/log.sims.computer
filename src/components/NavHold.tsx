"use client";

import { use, useEffect, useLayoutEffect, type ReactNode } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useClientRender } from "@/lib/client/useClientRender";

/**
 * How long a tapped page may take before its loading skeleton shows. The
 * push starts with the tap (PagePush's pushOnTap: the page you're on moves
 * off, an empty page slides in) and the new page joins the slide when it is
 * in, whole; a local server has one in 200-650ms. The slide takes
 * PAGE_PUSH_MS (450); the empty page then stays at most ~250ms more before
 * the skeleton shows. Not sooner: once a skeleton is on screen React holds
 * it at least 300ms (its Suspense reveal throttle), so a page arriving just
 * after a shorter hold would show up later than if it had waited. Without
 * the slide (reduced motion, a mouse or trackpad) the page you're on stays this long, its tapped
 * link dimmed as pending.
 */
export const NAV_HOLD_MS = 700;

// After hydration only: a skeleton streamed with a first page load shows at once.
let ready = false;
// Back/forward (popstate) until it commits: never held (the iOS edge swipe
// has already shown where it goes; holding would put the page swiped away
// back on screen).
let traversing = false;
// The tapped navigation's hold: one promise, resolved when the skeleton may
// show; null when no tapped navigation is under way.
let gate: Promise<void> | null = null;
let gateEnds = 0;

/**
 * A link was tapped (PressFeedback, which also keeps it dimmed as pending):
 * its page may hold for NAV_HOLD_MS from now. Only taps hold: a navigation
 * started any other way (router.push after a menu, back/forward) has no
 * pending link to answer the finger, so its skeleton shows at once, as
 * before.
 */
export function noteNavTap(): void {
  const now = performance.now();
  traversing = false;
  gateEnds = now + NAV_HOLD_MS;
  gate = new Promise((resolve) => window.setTimeout(resolve, NAV_HOLD_MS));
}

/**
 * Rendered first inside every loading.tsx skeleton, and (HeldFallback)
 * inside the skeletons a page streams its main list or rows behind. While a
 * tapped navigation's hold runs it suspends: React then has no fallback it
 * can show for the new page, so the navigation (a transition) keeps the
 * current page on screen and commits the new page directly once its content
 * is in; if that takes longer, the skeleton shows when the hold ends.
 * Otherwise (server render, hydration, back/forward, no tap, the hold over,
 * the page committed) it renders nothing and holds nothing. No timers on
 * the server, no requests: it only waits.
 */
export default function NavHold(): null {
  // Hydrating a skeleton streamed with a page load: never suspend (it must match the server's).
  const clientRender = useClientRender();
  if (!clientRender || !ready || traversing || !gate) return null;
  if (performance.now() >= gateEnds) return null;
  use(gate);
  return null;
}

/** A page's own skeleton (a Suspense fallback) that holds like loading.tsx during a tapped navigation. */
export function HeldFallback({ children }: { children: ReactNode }) {
  return (
    <>
      <NavHold />
      {children}
    </>
  );
}

/**
 * The new page's images that are on screen (or will be once it has slid
 * in) start loading at once and, when already in memory, decode for its
 * first frame: next/image makes them lazy and async-decoded, which can
 * leave even a cached image out of the first frame or two. Sizes and looks
 * are untouched.
 */
function eagerImagesOnScreen(): void {
  const inner = document.querySelector("[data-page-push]")?.firstElementChild ?? document.body;
  const left = inner.getBoundingClientRect().left;
  const w = window.innerWidth;
  const h = window.innerHeight;
  for (const img of inner.querySelectorAll<HTMLImageElement>('img[loading="lazy"], img[decoding="async"]')) {
    const r = img.getBoundingClientRect();
    if (r.bottom <= 0 || r.top >= h || r.right - left <= 0 || r.left - left >= w || r.width === 0) continue;
    if (img.loading === "lazy") img.loading = "eager";
    // Already in memory: decode it for this frame. (Not one still loading:
    // a big picture decoded on arrival would hold up a frame of the push.)
    if (img.decoding === "async" && img.complete) img.decoding = "sync";
  }
}

/**
 * Mounted once in the root layout: marks the app hydrated, notes
 * back/forward, and when a navigation commits (a new path or query) ends
 * its hold and puts the new page's on-screen images in its first frame.
 */
export function NavHoldRoot(): null {
  const pathname = usePathname();
  const search = useSearchParams();
  useEffect(() => {
    ready = true;
    const onPop = () => {
      traversing = true;
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useLayoutEffect(() => {
    traversing = false;
    gate = null;
    if (ready) eagerImagesOnScreen();
  }, [pathname, search]);
  return null;
}
