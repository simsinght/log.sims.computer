"use client";

import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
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
 * Dragging (the Apple Music tab bar's): a finger (or mouse) put down on the
 * control and moved sideways past DRAG_START_PX picks the block up: it
 * follows the finger (with reduced motion it jumps from segment to segment
 * instead), the segment under it lit, and the segment under the finger on
 * release is chosen (by clicking it, so buttons and links work alike). A
 * mostly vertical move lets go and leaves the page to scroll; the control is
 * touch-action: pan-y, so a sideways drag neither scrolls the page nor (away
 * from the screen edge) goes back. Pointer capture holds the drag once it
 * starts, never before, so a plain tap is the same click as ever.
 * Tab semantics (tablist / tab, arrow keys, Home / End). Either buttons
 * (`onChange`) or links (`hrefFor`: the URL holds the choice, e.g. a full
 * page's tabs). `panelId`: the element the tabs control.
 */
// Sideways movement that starts a drag; vertical movement that ends one.
const DRAG_START_PX = 6;
const DRAG_VERTICAL_PX = 10;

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
  // Every segment's place (for the dark copy of the labels under the block).
  const [boxes, setBoxes] = useState<{ left: number; width: number }[]>([]);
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
      const all = refs.current.slice(0, segments.length).map((s) => {
        const sr = s?.getBoundingClientRect();
        return sr ? { left: sr.left - t.left - track.clientLeft, width: sr.width } : { left: 0, width: 0 };
      });
      setBoxes((prev) =>
        prev.length === all.length && prev.every((b, i) => Math.abs(b.left - all[i].left) < 0.01 && Math.abs(b.width - all[i].width) < 0.01) ? prev : all,
      );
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
  // The drag in progress: where it started; active once it moved sideways.
  const drag = useRef<{ id: number; x: number; y: number; active: boolean; index: number } | null>(null);
  // While dragging: the segment under the finger and the block's place.
  const [dragAt, setDragAt] = useState<{ index: number; left: number; width: number } | null>(null);
  // Set when a drag ends: the click it can leave on the control is swallowed
  // (cleared by that click or the next press).
  const dragEnded = useRef(false);
  const rel = (el: HTMLElement) => {
    const track = trackRef.current!;
    const r = el.getBoundingClientRect();
    return { left: r.left - track.getBoundingClientRect().left - track.clientLeft, width: r.width };
  };
  const follow = (clientX: number) => {
    const track = trackRef.current;
    const els = refs.current.slice(0, segments.length);
    if (!track || els.some((el) => !el)) return;
    const x = clientX - track.getBoundingClientRect().left - track.clientLeft;
    const boxes = els.map((el) => rel(el!));
    // The segment under the finger, or the nearest one.
    let index = 0;
    let best = Infinity;
    boxes.forEach((b, i) => {
      const d = x < b.left ? b.left - x : x > b.left + b.width ? x - b.left - b.width : 0;
      if (d < best) {
        best = d;
        index = i;
      }
    });
    const width = boxes[index].width;
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    const first = boxes[0].left;
    const last = boxes[boxes.length - 1].left + boxes[boxes.length - 1].width - width;
    if (drag.current) drag.current.index = index;
    const left = reduced ? boxes[index].left : Math.min(Math.max(x - width / 2, first), last);
    setDragAt((d) => (d && d.index === index && Math.abs(d.left - left) < 0.5 && Math.abs(d.width - width) < 0.01 ? d : { index, left, width }));
  };
  const endDrag = () => {
    drag.current = null;
    setDragAt(null);
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!e.isPrimary || (e.pointerType === "mouse" && e.button !== 0) || segments.length < 2) return;
    dragEnded.current = false;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, active: false, index: selected };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.active) {
      const dx = Math.abs(e.clientX - d.x);
      const dy = Math.abs(e.clientY - d.y);
      if (dy > DRAG_VERTICAL_PX && dy > dx) {
        endDrag();
        return;
      }
      if (dx < DRAG_START_PX || dx < dy) return;
      d.active = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // The pointer is gone already; the drag just ends with it.
      }
    }
    follow(e.clientX);
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const { active, index } = d;
    endDrag();
    if (!active) return;
    dragEnded.current = true;
    if (index !== selected) refs.current[index]?.click();
  };
  const onPointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.id === e.pointerId) endDrag();
  };
  // Only the control's own capture: a touch's implicit capture on the segment
  // it went down on is lost (bubbling up here) when the control takes over.
  const onLostPointerCapture = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.target === e.currentTarget) onPointerCancel(e);
  };
  const onClickCapture = (e: ReactMouseEvent<HTMLDivElement>) => {
    // The click a drag leaves behind (a synthetic .click() has detail 0).
    if (e.detail !== 0 && dragEnded.current) {
      dragEnded.current = false;
      e.preventDefault();
      e.stopPropagation();
    }
  };
  const lens = dragAt ?? box;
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
  // While dragging the only marks are the lens (under the finger) and a grey
  // ghost on the segment still chosen; no segment shows its pressed or hover
  // state (iOS keeps :active on the one the touch went down on). Hover only
  // where there is a real hover (no sticky hover after a tap).
  const dragging = dragAt !== null;
  // The label's padding and type, shared by the segments and their dark copy.
  const labelCls = `${compact ? `${dense ? "px-3" : "px-4"} text-sm` : "px-2 text-[15px]"} flex items-center justify-center gap-1.5 whitespace-nowrap font-semibold`;
  // `on`: the chosen segment before the block is measured (it paints its own
  // block and dark label then). Once the block is there every segment's own
  // label is the light one and the block, drawn over them, carries the dark
  // copy: the colour changes exactly where the block's edge is.
  const cls = (on: boolean, ghost: boolean) =>
    `${
      compact
        ? `relative h-7 min-w-14 flex-none before:absolute before:inset-x-0 before:-inset-y-2 before:content-[''] rounded-full`
        : "h-11 min-w-0 flex-1 basis-0 rounded-[10px]"
    } ${labelCls} relative z-[1] transition-colors duration-200 ease-out motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 ${
      on
        ? `${box ? "" : "bg-white"} text-black active:bg-black/[0.06]`
        : ghost
          ? "bg-white/[0.08] text-gray-200"
          : `text-gray-400 ${dragging ? "" : "[@media(hover:hover)]:hover:text-gray-200 active:bg-white/[0.08]"}`
    }`;
  // The block and its copy move together: the same transition on both, the
  // copy translated back by the block's offset, so they never drift.
  const slide = dragAt ? "" : animate ? "transition-transform duration-200 ease-out motion-reduce:transition-none" : "";
  return (
    <div
      role="tablist"
      aria-label={label}
      ref={trackRef}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      onClickCapture={onClickCapture}
      onDragStart={(e) => e.preventDefault()}
      className={`relative touch-pan-y select-none ${compact ? "inline-flex gap-0.5 rounded-full p-0.5" : "flex gap-1 rounded-xl p-1"} bg-white/[0.06] ${className}`}
      data-segmented={size}
      data-dragging={dragAt ? "" : undefined}
    >
      {lens && (
        <span
          aria-hidden
          data-segment-indicator
          className={`pointer-events-none absolute bottom-0.5 top-0.5 left-0 z-[2] overflow-hidden bg-white ${compact ? "rounded-full" : "!bottom-1 !top-1 rounded-[10px]"} ${
            dragAt
              ? "transition-[width] duration-200 ease-out motion-reduce:transition-none"
              : animate
                ? "transition-[transform,width] duration-200 ease-out motion-reduce:transition-none"
                : ""
          }`}
          style={{ width: lens.width, transform: `translateX(${lens.left}px)` }}
        >
          {/* The labels again, dark, where the segments are: only the part
              under the block shows. Inert copy: hidden from assistive tech,
              nothing to focus or press. */}
          <span
            data-segment-copy
            className={`absolute inset-y-0 left-0 ${slide}`}
            style={{ transform: `translateX(${-lens.left}px)` }}
          >
            {boxes.length === segments.length &&
              segments.map((s, i) => (
                <span
                  key={s.value}
                  className={`absolute inset-y-0 ${labelCls} text-black`}
                  style={{ left: boxes[i].left, width: boxes[i].width }}
                >
                  {s.label}
                  {countOf(s, true)}
                </span>
              ))}
          </span>
        </span>
      )}
      {segments.map((s, i) => {
        const on = !box && s.value === value;
        const common = {
          role: "tab" as const,
          "aria-selected": s.value === value,
          "aria-controls": panelId,
          tabIndex: s.value === value ? 0 : -1,
          id: s.id,
          onKeyDown: (e: KeyboardEvent<HTMLElement>) => onKeyDown(e, i),
          className: cls(on, dragging && s.value === value),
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
            draggable={false}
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
