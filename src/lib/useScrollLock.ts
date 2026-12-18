"use client";

import { useLayoutEffect, type RefObject } from "react";

/**
 * Locks the page behind a modal so no touch anywhere — the scrim, the
 * modal's own body, a picker wheel at its end stop — scrolls or rubber-bands
 * it, including in iOS Safari / standalone PWAs, where `overflow: hidden` on
 * <body> is not enough:
 *
 *  - <body> is pinned with `position: fixed` at `top: -scrollY`, so the page
 *    stays exactly where it was and there is nothing left to scroll. It keeps
 *    its own `display: flex` column; width is set explicitly because a fixed
 *    box shrinks to fit. The scroll position is restored on unlock, unless the
 *    route changed while locked (the new page owns its scroll position).
 *  - A non-passive touchmove guard cancels any move that would not scroll an
 *    element inside `allowWithin` in the direction of the drag: a drag on
 *    something that doesn't scroll, or past the end of something that does,
 *    is exactly what iOS would otherwise hand to the page.
 *
 * Reference-counted, so two locks (nested modals) unlock once, at the end.
 */
let locks = 0;
let saved: {
  scrollY: number;
  href: string;
  body: Partial<CSSStyleDeclaration>;
  htmlOverscroll: string;
} | null = null;

const BODY_KEYS = ["position", "top", "left", "right", "width", "overflow"] as const;

function lock() {
  locks += 1;
  if (locks > 1) return;
  const body = document.body;
  const scrollY = window.scrollY;
  const prev: Partial<CSSStyleDeclaration> = {};
  for (const key of BODY_KEYS) prev[key] = body.style[key];
  saved = {
    scrollY,
    href: window.location.pathname + window.location.search,
    body: prev,
    htmlOverscroll: document.documentElement.style.overscrollBehavior,
  };
  body.style.position = "fixed";
  body.style.top = `-${scrollY}px`;
  body.style.left = "0";
  body.style.right = "0";
  body.style.width = "100%";
  body.style.overflow = "hidden";
  document.documentElement.style.overscrollBehavior = "none";
}

function unlock() {
  locks = Math.max(0, locks - 1);
  if (locks > 0 || !saved) return;
  const { scrollY, href, body: prev, htmlOverscroll } = saved;
  saved = null;
  const body = document.body;
  for (const key of BODY_KEYS) body.style[key] = prev[key] ?? "";
  document.documentElement.style.overscrollBehavior = htmlOverscroll;
  if (window.location.pathname + window.location.search === href) {
    window.scrollTo({ top: scrollY, left: 0, behavior: "instant" });
  }
}

function scrollsVertically(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  const overflowY = window.getComputedStyle(el).overflowY;
  return overflowY === "auto" || overflowY === "scroll";
}

export function useScrollLock(
  active: boolean,
  allowWithin?: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    if (!active) return;
    lock();

    let startY = 0;
    function onTouchStart(e: TouchEvent) {
      if (e.touches.length === 1) startY = e.touches[0].clientY;
    }
    function onTouchMove(e: TouchEvent) {
      // Leave pinch-zoom alone.
      if (e.touches.length !== 1 || !e.cancelable) return;
      const dy = e.touches[0].clientY - startY;
      let node = e.target instanceof HTMLElement ? e.target : null;
      // A panel floating over the locked one (History's Show-all popover)
      // marks itself data-scroll-allow: its own list scrolls too.
      const root = (node?.closest("[data-scroll-allow]") as HTMLElement | null) ?? allowWithin?.current ?? null;
      // A drag inside the focused field is caret/selection work; leave it be.
      if (
        node &&
        node === document.activeElement &&
        (node.tagName === "INPUT" || node.tagName === "TEXTAREA")
      ) {
        return;
      }
      while (node && root && root.contains(node)) {
        if (scrollsVertically(node)) {
          // Finger moving down scrolls towards the top, and vice versa.
          const atTop = node.scrollTop <= 0;
          const atBottom =
            node.scrollTop + node.clientHeight >= node.scrollHeight - 1;
          if ((dy > 0 && atTop) || (dy < 0 && atBottom)) break;
          return;
        }
        if (node === root) break;
        node = node.parentElement;
      }
      e.preventDefault();
    }
    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      document.removeEventListener("touchstart", onTouchStart);
      document.removeEventListener("touchmove", onTouchMove);
      unlock();
    };
  }, [active, allowWithin]);
}
