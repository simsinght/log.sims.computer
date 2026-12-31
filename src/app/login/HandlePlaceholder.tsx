"use client";

import { useEffect, useRef, useState } from "react";
import {
  PLACEHOLDER_FADE_MS,
  PLACEHOLDER_HANDLES,
  PLACEHOLDER_HOLD_MS,
  PLACEHOLDER_PREFIX,
} from "./placeholderHandles";

/**
 * "your.domain or you.bsky.social": the prefix never changes; only the
 * handle after it does, slowly. It holds 4 s, fades out over 1.2 s (a CSS
 * opacity transition on that span alone, ease-in-out), is swapped for the
 * next once the fade has ended (transitionend, so the swap happens while it
 * is invisible), and fades back in over 1.2 s. Being last, its changing
 * width moves nothing. Starts on bsky.social, fully visible (the server
 * render and the first paint agree). Holds still while `paused` (the field
 * has focus; with text it isn't shown at all, so its timer goes with it),
 * while the tab is hidden, and for good under prefers-reduced-motion. One
 * timer at a time: the hold before each fade.
 */
export function HandlePlaceholder({ paused }: { paused: boolean }) {
  const [i, setI] = useState(0);
  const [fading, setFading] = useState(false);
  const [still, setStill] = useState(true);
  // A handle was just swapped in: its fade in counts before the hold.
  const cameIn = useRef(false);

  // Moves only when motion is welcome and the tab is visible.
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setStill(motion.matches || document.visibilityState !== "visible");
    update();
    motion.addEventListener("change", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      motion.removeEventListener("change", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  // The hold: after the handle came in (or on arrival), start the fade out.
  // Stopped, a fade under way turns back and the handle stays.
  useEffect(() => {
    if (paused || still) {
      setFading(false);
      return;
    }
    if (fading) return;
    const wait = PLACEHOLDER_HOLD_MS + (cameIn.current ? PLACEHOLDER_FADE_MS : 0);
    cameIn.current = false;
    const hold = setTimeout(() => setFading(true), wait);
    return () => clearTimeout(hold);
  }, [paused, still, fading]);

  return (
    <span className="truncate" data-handle-placeholder>
      {PLACEHOLDER_PREFIX}
      <span
        style={{
          opacity: fading ? 0 : 1,
          transitionProperty: "opacity",
          transitionDuration: `${PLACEHOLDER_FADE_MS}ms`,
          // CSS's own ease-in-out (symmetric), not Tailwind's steeper one.
          transitionTimingFunction: "ease-in-out",
        }}
        onTransitionEnd={(e) => {
          // Faded out: the next handle, then back in.
          if (e.propertyName !== "opacity" || !fading) return;
          cameIn.current = true;
          setI((n) => (n + 1) % PLACEHOLDER_HANDLES.length);
          setFading(false);
        }}
        data-handle-rotating
      >
        {PLACEHOLDER_HANDLES[i]}
      </span>
    </span>
  );
}
