"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";

/**
 * "Watched through": a slider over a show's aired regular seasons, on the
 * segmented control's capsule track (src/components/ui/SegmentedControl.tsx)
 * with the season numbers inside it. One continuous fill runs from the left
 * edge to the thumb (the white lens, carrying the chosen season's number):
 * the seasons already watched brighter, the ones Save would mark dimmer;
 * past the thumb, grey numbers on the bare track. Over 17 seasons the
 * numbers inside become dots with the ends and every tenth kept.
 *
 * Stops are 1-based positions in `labels` (the season numbers, in order).
 * The thumb never goes below `floor` (the seasons already watched: the sheet
 * only adds). A press anywhere on the track jumps the thumb to the season
 * under it (a tap on a number picks it) and a drag follows the finger; the
 * track owns horizontal moves (touch-action: pan-y, as the star row) and
 * never starts the sheet's swipe-to-close ([data-no-sheet-drag]). Keyboard:
 * arrows step, Home / End go to the floor / the last season.
 */
export default function SeasonSlider({
  labels,
  value,
  floor,
  watched,
  onChange,
  label,
  disabled = false,
}: {
  labels: number[];
  value: number;
  floor: number;
  // Stops already fully watched from the first one (the brighter fill).
  watched: number;
  onChange: (stop: number) => void;
  label: string;
  disabled?: boolean;
}) {
  const rail = useRef<HTMLDivElement | null>(null);
  const dragging = useRef<number | null>(null);
  const count = labels.length;
  const clamp = (v: number) => Math.min(count, Math.max(floor, v));

  function at(clientX: number): number {
    const r = rail.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return value;
    return clamp(Math.ceil(((clientX - r.left) / r.width) * count));
  }
  function set(next: number) {
    if (next !== value) onChange(next);
  }
  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    dragging.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is gone already
    }
    set(at(e.clientX));
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (dragging.current !== e.pointerId) return;
    set(at(e.clientX));
  }
  function onPointerEnd(e: PointerEvent<HTMLDivElement>) {
    if (dragging.current === e.pointerId) dragging.current = null;
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = value + 1;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = value - 1;
    else if (e.key === "Home") next = floor;
    else if (e.key === "End") next = count;
    if (next === null) return;
    e.preventDefault();
    set(clamp(next));
  }

  const pct = (i: number) => (i / count) * 100;
  // Numbers inside while each fits its cell (about 20px on a 402pt phone).
  const dense = count > 17;
  // The lens: the cell's width when cells are narrow (round, as the
  // segmented control's compact lens), at most 44px; at least 36px where
  // cells are too narrow for a number.
  const thumbW = dense ? "36px" : `min(44px, ${pct(1)}%)`;
  const end = `${pct(value)}%`;
  const landmark = (n: number) => n === 0 || n === count - 1 || labels[n] % 10 === 0;

  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={floor}
      aria-valuemax={count}
      aria-valuenow={value}
      aria-valuetext={`Season ${labels[value - 1]}`}
      aria-disabled={disabled || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
      className="relative flex h-8 touch-pan-y select-none rounded-full bg-white/[0.06] p-0.5 outline-none [-webkit-tap-highlight-color:transparent] focus-visible:ring-2 focus-visible:ring-white/40"
      data-season-slider
      data-no-sheet-drag
    >
      <div ref={rail} className="relative flex flex-1">
        {/* What Save would mark: the fill up to the thumb. */}
        <span aria-hidden className="absolute inset-y-0 left-0 rounded-full bg-white/[0.10]" style={{ width: end }} />
        {/* Already watched: brighter. */}
        {watched > 0 && (
          <span
            aria-hidden
            className="absolute inset-y-0 left-0 rounded-full bg-white/[0.22]"
            style={{ width: `max(${pct(Math.min(watched, value))}%, 28px)` }}
          />
        )}
        {labels.map((n, i) => {
          const stop = i + 1;
          const done = stop <= watched;
          const marked = stop > watched && stop <= value;
          const tone = done ? "text-gray-100" : marked ? "text-gray-300" : "text-gray-500";
          const near = Math.abs(stop - value);
          return (
            <span
              key={n}
              aria-hidden
              className={`relative z-[1] flex h-7 min-w-0 flex-1 basis-0 items-center justify-center text-[13px] font-semibold tabular-nums ${tone}`}
            >
              {stop === value ? null : dense ? (
                landmark(i) && near > 2 ? (
                  <span className="text-[11px]">{n}</span>
                ) : near > 1 ? (
                  <span className={`block h-[3px] w-[3px] rounded-full ${done ? "bg-gray-200" : marked ? "bg-gray-400" : "bg-gray-600"}`} />
                ) : null
              ) : (
                n
              )}
            </span>
          );
        })}
        {/* The thumb: its right edge at the fill's end. */}
        <span
          aria-hidden
          className="absolute inset-y-0 z-[2] flex items-center justify-center rounded-full bg-white text-[13px] font-semibold tabular-nums text-black"
          style={{ left: `calc(${end} - ${thumbW})`, width: thumbW }}
          data-season-slider-thumb
        >
          {labels[value - 1]}
        </span>
      </div>
    </div>
  );
}
