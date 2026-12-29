"use client";

import { useEffect, useRef } from "react";

/**
 * The frosted strip behind the status bar (globals.css "The status bar"):
 * one fixed box as tall as the top safe-area inset. It marks itself
 * data-scrolled once the page is off the top, which is when a page with a
 * hero image shows it (at rest the picture runs clear behind the clock).
 */
export default function StatusBarStrip() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      el.toggleAttribute("data-scrolled", window.scrollY > 8);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
  return <div ref={ref} className="status-strip" aria-hidden="true" />;
}
