"use client";

import { useLayoutEffect, useState } from "react";
import { itemsWithinRows } from "@/lib/tags";

/**
 * How many items of a wrapping row to render so they fill at most `rows`
 * lines, with no item cut and no "more" control. Returns the count and a
 * ref for the row (its children are the items). `key` names the items'
 * content: when it changes, the row mounts, or the window is resized, every
 * item renders once, is measured before paint, and the count is cut to what
 * fits. Infinity until measured (and while the row isn't mounted).
 */
export function useRowLimit(
  rows: number,
  key: string,
): [number, (el: HTMLElement | null) => void] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [fit, setFit] = useState<{ el: HTMLElement; key: string; width: number; n: number } | null>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const measured = fit !== null && fit.el === el && fit.key === key && fit.width === width;

  // Measures only when every item is rendered (the count is stale or
  // unknown) and the row is mounted.
  useLayoutEffect(() => {
    if (measured || !el) return;
    const tops = Array.from(el.children, (c) => c.getBoundingClientRect().top);
    setFit({ el, key, width, n: itemsWithinRows(tops, rows) });
  }, [measured, el, key, width, rows]);

  return [measured ? fit.n : Infinity, setEl];
}
