"use client";

import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import Link from "next/link";

export interface Segment<T extends string> {
  value: T;
  label: string;
  // A secondary number after the label (smaller, greyer), e.g. how many.
  count?: number;
  // The tab's element id (for a panel's aria-labelledby).
  id?: string;
}

/**
 * A segmented control: a dark rounded track, the chosen segment a filled
 * white block (the Cast | Crew control's look). `size`:
 *  - "full": across the content width, equal segments, 44px, 15px labels;
 *  - "compact": a capsule, sized to its labels, at least 56px each, 16px padding (beside a heading), 32px tall with 14px
 *    labels; each segment's hit area reaches 44px tall (a pseudo-element)
 *    without the control growing.
 * The selection is one white block under the chosen segment that slides
 * (and resizes: compact segments are as wide as their labels) to the next
 * one over 200ms, the labels' colour changing with it; no slide on the
 * first render or with reduced motion. It is measured from the segments
 * (ResizeObserver, so it stays right after fonts load or the layout
 * changes); until then the chosen segment paints its own block.
 * Tab semantics (tablist / tab, arrow keys, Home / End). Either buttons
 * (`onChange`) or links (`hrefFor`: the URL holds the choice, e.g. a full
 * page's tabs). `panelId`: the element the tabs control.
 */
function countOf<T extends string>(s: Segment<T>, on: boolean) {
  if (s.count === undefined) return null;
  return (
    <span className={`text-xs font-normal tabular-nums transition-colors duration-200 motion-reduce:transition-none ${on ? "text-black/45" : "text-gray-600"}`}>
      {s.count}
    </span>
  );
}

export default function SegmentedControl<T extends string>({
  label,
  segments,
  value,
  onChange,
  hrefFor,
  panelId,
  size = "full",
  dense = false,
  className = "",
}: {
  label: string;
  segments: Segment<T>[];
  value: T;
  onChange?: (v: T) => void;
  hrefFor?: (v: T) => string;
  panelId?: string;
  size?: "full" | "compact";
  // Compact only: 12px padding instead of 16 (three segments with counts
  // beside a heading on a 360pt phone).
  dense?: boolean;
  className?: string;
}) {
  const compact = size === "compact";
  const refs = useRef<(HTMLElement | null)[]>([]);
  const trackRef = useRef<HTMLDivElement>(null);
  const selected = Math.max(0, segments.findIndex((s) => s.value === value));
  // The block's place, measured; null until the first measurement.
  const [box, setBox] = useState<{ left: number; width: number } | null>(null);
  // Slides only after it has been placed once (no slide on first render).
  const [animate, setAnimate] = useState(false);
  useLayoutEffect(() => {
    const track = trackRef.current;
    const measure = () => {
      const el = refs.current[selected];
      if (!el || !track) return;
      // Sub-pixel exact (offsetLeft/Width round to whole pixels).
      const r = el.getBoundingClientRect();
      const t = track.getBoundingClientRect();
      const left = r.left - t.left - track.clientLeft;
      const width = r.width;
      setBox((b) => (b && Math.abs(b.left - left) < 0.01 && Math.abs(b.width - width) < 0.01 ? b : { left, width }));
    };
    measure();
    if (!track || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(track);
    for (const el of refs.current) if (el) ro.observe(el);
    return () => ro.disconnect();
  }, [selected, segments.length]);
  useLayoutEffect(() => {
    if (box && !animate) {
      const id = requestAnimationFrame(() => setAnimate(true));
      return () => cancelAnimationFrame(id);
    }
  }, [box, animate]);
  const onKeyDown = (e: KeyboardEvent<HTMLElement>, i: number) => {
    let next: number | null = null;
    if (e.key === "ArrowRight") next = (i + 1) % segments.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + segments.length) % segments.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = segments.length - 1;
    if (next === null) return;
    e.preventDefault();
    refs.current[next]?.focus();
    if (!hrefFor) onChange?.(segments[next].value);
  };
  const cls = (on: boolean) =>
    `${
      compact
        ? `relative h-7 min-w-14 flex-none ${dense ? "px-3" : "px-4"} text-sm before:absolute before:inset-x-0 before:-inset-y-2 before:content-[''] rounded-full`
        : "h-11 min-w-0 flex-1 basis-0 px-2 text-[15px] rounded-[10px]"
    } relative z-[1] flex items-center justify-center gap-1.5 whitespace-nowrap font-semibold transition-colors duration-200 ease-out motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
      on
        ? `${box ? "" : "bg-white"} text-black active:bg-black/[0.06]`
        : "text-gray-400 hover:text-gray-200 active:bg-white/[0.08]"
    }`;
  return (
    <div
      role="tablist"
      aria-label={label}
      ref={trackRef}
      className={`relative ${compact ? "inline-flex gap-0.5 rounded-full p-0.5" : "flex gap-1 rounded-xl p-1"} bg-white/[0.06] ${className}`}
      data-segmented={size}
    >
      {box && (
        <span
          aria-hidden
          data-segment-indicator
          className={`pointer-events-none absolute bottom-0.5 top-0.5 left-0 bg-white ${compact ? "rounded-full" : "!bottom-1 !top-1 rounded-[10px]"} ${
            animate ? "transition-[transform,width] duration-200 ease-out motion-reduce:transition-none" : ""
          }`}
          style={{ width: box.width, transform: `translateX(${box.left}px)` }}
        />
      )}
      {segments.map((s, i) => {
        const on = s.value === value;
        const common = {
          role: "tab" as const,
          "aria-selected": on,
          "aria-controls": panelId,
          tabIndex: on ? 0 : -1,
          id: s.id,
          onKeyDown: (e: KeyboardEvent<HTMLElement>) => onKeyDown(e, i),
          className: cls(on),
        };
        return hrefFor ? (
          <Link
            key={s.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            href={hrefFor(s.value)}
            replace
            scroll={false}
            prefetch={false}
            {...common}
          >
            {s.label}
            {countOf(s, on)}
          </Link>
        ) : (
          <button
            key={s.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            onClick={() => onChange?.(s.value)}
            {...common}
          >
            {s.label}
            {countOf(s, on)}
          </button>
        );
      })}
    </div>
  );
}
