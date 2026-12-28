"use client";

import { useEffect } from "react";

// How much of the layout viewport the keyboard must cover to count as up.
const KEYBOARD_THRESHOLD = 80;

/**
 * Lifts a fixed bottom bar (/history's search, the note page's composer)
 * above the iOS keyboard: `--kb` = layout viewport height
 * − (visual viewport height + offsetTop), i.e. how much of the layout
 * viewport the keyboard covers, written straight to the bar (no React state),
 * once a frame at most (the search frame's approach, src/components/search2/SearchFrame.tsx). Only while `on` (the field
 * has focus).
 */
export function useKeyboardLift(
  ref: React.RefObject<HTMLElement | null>,
  on: boolean
) {
  useEffect(() => {
    const el = ref.current;
    const vv = window.visualViewport;
    if (!el || !on || !vv) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      // Pinch-zoomed: leave it where it is rather than chase the zoom.
      if (vv.scale > 1.01) return;
      const kb = Math.max(
        0,
        Math.round(window.innerHeight - (vv.height + vv.offsetTop))
      );
      el.style.setProperty("--kb", `${kb}px`);
      el.toggleAttribute("data-keyboard", kb > KEYBOARD_THRESHOLD);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      el.removeAttribute("data-keyboard");
    };
  }, [ref, on]);
}
