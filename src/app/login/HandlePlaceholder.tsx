"use client";

import { useEffect, useState } from "react";
import { PLACEHOLDER_HANDLES, PLACEHOLDER_SUFFIX } from "./placeholderHandles";

const EVERY_MS = 3000;
const FADE_MS = 200;

/**
 * "you.bsky.social or your.domain", the first handle changing every 3 s
 * through PLACEHOLDER_HANDLES with a short fade. Always starts on
 * bsky.social (the server render and the first paint agree). Holds still
 * while `paused` (the field has focus; with text it isn't shown at all, so
 * its timers go with it), while the tab is hidden, and for good under
 * prefers-reduced-motion.
 */
export function HandlePlaceholder({ paused }: { paused: boolean }) {
  const [i, setI] = useState(0);
  const [shown, setShown] = useState(true);
  const [still, setStill] = useState(true);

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

  useEffect(() => {
    if (paused || still) {
      setShown(true);
      return;
    }
    let swap: ReturnType<typeof setTimeout> | undefined;
    const timer = setInterval(() => {
      setShown(false);
      swap = setTimeout(() => {
        setI((n) => (n + 1) % PLACEHOLDER_HANDLES.length);
        setShown(true);
      }, FADE_MS);
    }, EVERY_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(swap);
    };
  }, [paused, still]);

  return (
    <span
      className="truncate transition-opacity duration-200 ease-out"
      style={{ opacity: shown ? 1 : 0 }}
      data-handle-placeholder
    >
      {PLACEHOLDER_HANDLES[i]}
      {PLACEHOLDER_SUFFIX}
    </span>
  );
}
