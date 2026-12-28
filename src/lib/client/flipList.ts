"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";

/** How long a list change animates (ms): short, as the app's other 200 ms moves. */
export const LIST_MOVE_MS = 240;

export function reducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Animates a keyed list's changes (FLIP, Web Animations): the children of
 * `container` carrying `data-flip-key` slide from where they were to where
 * they are now, and a child that wasn't there before eases in (fades up
 * from 96%). Nothing on the first render, nothing under reduced motion, no
 * scrolling. `keys` is the list's key order, so the effect runs only when it
 * changes. Used by Next up (src/components/Watching.tsx) for a card that
 * arrives (a watchlist add from Discover's season card) or leaves.
 */
export function useFlipList(container: RefObject<HTMLElement | null>, keys: string): void {
  const rects = useRef<Map<string, DOMRect> | null>(null);
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    // Relative to the list, so a page scroll between renders moves nothing.
    const box = el.getBoundingClientRect();
    const items = [...el.querySelectorAll<HTMLElement>("[data-flip-key]")];
    const now = new Map(
      items.map((n) => {
        const r = n.getBoundingClientRect();
        return [n.dataset.flipKey as string, new DOMRect(r.left - box.left, r.top - box.top, r.width, r.height)];
      }),
    );
    const before = rects.current;
    rects.current = now;
    if (!before || reducedMotion() || typeof items[0]?.animate !== "function") return;
    for (const n of items) {
      const key = n.dataset.flipKey as string;
      const was = before.get(key);
      const is = now.get(key) as DOMRect;
      if (!was) {
        n.animate([{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "none" }], {
          duration: LIST_MOVE_MS,
          easing: "ease-out",
        });
      } else if (was.left !== is.left || was.top !== is.top) {
        n.animate([{ transform: `translate(${was.left - is.left}px, ${was.top - is.top}px)` }, { transform: "none" }], {
          duration: LIST_MOVE_MS,
          easing: "ease-out",
        });
      }
    }
  }, [container, keys]);
}
