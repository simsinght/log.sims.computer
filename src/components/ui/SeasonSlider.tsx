"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";

/**
 * "Mark seasons watched": a slider over a show's aired regular seasons, on the
 * segmented control's capsule track (src/components/ui/SegmentedControl.tsx)
 * with the season numbers inside it. One continuous fill runs from the left
 * edge to the thumb (the white lens, at the RIGHT end of the chosen season's
 * cell, so the last season's lens meets the track's right inset as the fill
 * meets its left one). Each number sits where the lens would centre it (its
 * cell's right edge less half a lens) and never moves: chosen, it only turns
 * black; in the fill, under the lens or on the bare track, the same place:
 * the seasons already watched brighter, the ones Save would mark dimmer;
 * past the thumb, grey numbers on the bare track. Over 17 seasons the
 * numbers inside become dots with the ends and every tenth kept.
 *
 * Stops are 1-based positions in `labels` (the season numbers, in order).
 * The thumb never goes below `floor` (the first season not yet fully
 * watched: the sheet only adds). With `value` null nothing is chosen: the
 * watched seasons are filled and there is no lens until a tap or a drag. A tap on the track picks the season under it, and a sideways
 * drag follows the finger; a touch that moves vertically first is left to
 * scroll and changes nothing. The track owns horizontal moves (touch-action:
 * pan-y, as the star row) and never starts the sheet's swipe-to-close
 * ([data-no-sheet-drag]). Keyboard:
 * arrows step, Home / End go to the floor / the last season.
 *
 * Clearing the choice (onChange(null): no lens, no value): a tap or a drag
 * onto the already-watched part (below the floor), a tap on the lens itself,
 * or, by keyboard, Left / Down from the floor, Backspace or Delete.
 */
// Sideways movement that makes a touch a drag; vertical movement that lets
// it go (the segmented control's thresholds).
const DRAG_START_PX = 6;
const DRAG_VERTICAL_PX = 10;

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
  // The chosen season's stop, or null: none chosen yet (no lens, no fill
  // past what is watched).
  value: number | null;
  floor: number;
  // Stops already fully watched from the first one (the brighter fill).
  watched: number;
  // null: the choice cleared.
  onChange: (stop: number | null) => void;
  label: string;
  disabled?: boolean;
}) {
  const rail = useRef<HTMLDivElement | null>(null);
  // The press in progress: where it went down; active once it is a
  // sideways drag (a mouse press is active at once).
  // `changed`: the press already moved the value (a mouse press at once).
  const press = useRef<{ id: number; x: number; y: number; active: boolean; changed: boolean } | null>(null);
  const count = labels.length;
  const clamp = (v: number) => Math.min(count, Math.max(floor, v));

  // The stop under x, or null on the already-watched part (clears).
  function at(clientX: number): number | null {
    const r = rail.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return value;
    const raw = Math.ceil(((clientX - r.left) / r.width) * count);
    return raw < floor ? null : clamp(raw);
  }
  function set(next: number | null): boolean {
    if (next === value) return false;
    onChange(next);
    return true;
  }
  // Keys from no choice yet: the first season not watched (the floor).
  const from = value ?? floor - 1;
  // A finger moves the thumb only once its move is sideways (or on a tap,
  // at lift-off), so a vertical swipe that starts on the track scrolls the
  // sheet and leaves the value alone. A mouse press jumps at once.
  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    const mouse = e.pointerType === "mouse";
    press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, active: mouse, changed: false };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is gone already
    }
    if (mouse) press.current.changed = set(at(e.clientX));
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    if (!p.active) {
      const dx = Math.abs(e.clientX - p.x);
      const dy = Math.abs(e.clientY - p.y);
      if (dy > DRAG_VERTICAL_PX && dy > dx) {
        press.current = null;
        return;
      }
      if (dx < DRAG_START_PX || dx < dy) return;
      p.active = true;
    }
    if (set(at(e.clientX))) p.changed = true;
  }
  function onPointerUp(e: PointerEvent<HTMLDivElement>) {
    const p = press.current;
    if (!p || p.id !== e.pointerId) return;
    press.current = null;
    const under = at(e.clientX);
    // A tap on the lens (a press that changed nothing): clear the choice.
    if (!p.changed && value !== null && under === value && Math.abs(e.clientX - p.x) < DRAG_START_PX) {
      onChange(null);
      return;
    }
    // A tap: the season under the finger.
    if (!p.active) set(under);
  }
  function onPointerCancel(e: PointerEvent<HTMLDivElement>) {
    if (press.current?.id === e.pointerId) press.current = null;
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    if (e.key === "Backspace" || e.key === "Delete" || ((e.key === "ArrowLeft" || e.key === "ArrowDown") && value === floor)) {
      if (value === null) return;
      e.preventDefault();
      set(null);
      return;
    }
    let next: number | null = null;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") next = from + 1;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") next = value === null ? floor : from - 1;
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
  // With no choice the fill stops at what is watched.
  const shown = value ?? Math.min(watched, count);
  // A season's slot: a lens-wide box ending at its cell's right edge (never
  // past the track's left inset). The lens fills the chosen one; every
  // number is centred in its own, always.
  const slotLeft = (stop: number) => `max(0px, calc(${pct(stop)}% - ${thumbW}))`;
  // The fill ends at the cell's right edge (= the lens's right edge).
  const end = value === null ? `${pct(shown)}%` : `max(${thumbW}, ${pct(value)}%)`;
  const landmark = (n: number) => n === 0 || n === count - 1 || labels[n] % 10 === 0;

  return (
    <div
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={floor}
      aria-valuemax={count}
      aria-valuenow={value ?? undefined}
      aria-valuetext={value === null ? "None chosen" : `Season ${labels[value - 1]}`}
      aria-disabled={disabled || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
      className="relative flex h-8 touch-pan-y select-none rounded-full bg-white/[0.06] p-0.5 outline-none [-webkit-tap-highlight-color:transparent] focus-visible:ring-2 focus-visible:ring-white/40"
      data-season-slider
      data-no-sheet-drag
    >
      <div ref={rail} className="relative h-7 flex-1">
        {/* What Save would mark: the fill up to the thumb. */}
        {value !== null && (
          <span aria-hidden className="absolute inset-y-0 left-0 rounded-full bg-white/[0.10]" style={{ width: end }} />
        )}
        {/* Already watched: brighter. */}
        {watched > 0 && (
          <span
            aria-hidden
            className="absolute inset-y-0 left-0 rounded-full bg-white/[0.22]"
            style={{ width: `max(${pct(Math.min(watched, shown))}%, 28px)` }}
          />
        )}
        {/* The thumb: a white lens in the chosen season's slot, under its
            number (no text of its own). */}
        {value !== null && (
          <span
            aria-hidden
            className="absolute inset-y-0 z-[1] rounded-full bg-white"
            style={{ left: slotLeft(value), width: thumbW }}
            data-season-slider-thumb
          />
        )}
        {labels.map((n, i) => {
          const stop = i + 1;
          const chosen = stop === value;
          const done = stop <= watched;
          const marked = value !== null && stop > watched && stop <= value;
          // Colour only: the chosen number is black on the lens, same size
          // and weight, so nothing moves.
          const tone = chosen ? "text-black" : done ? "text-gray-100" : marked ? "text-gray-300" : "text-gray-500";
          const near = value === null ? Infinity : Math.abs(stop - value);
          return (
            <span
              key={n}
              aria-hidden
              className={`absolute inset-y-0 z-[2] flex items-center justify-center text-[13px] font-semibold tabular-nums ${tone}`}
              style={{ left: slotLeft(stop), width: thumbW }}
              data-season-num={n}
            >
              {dense ? (
                chosen || (landmark(i) && near > 2) ? (
                  // Centred in its slot, never pushing a neighbour.
                  <span className="whitespace-nowrap text-[11px]">{n}</span>
                ) : near > 1 ? (
                  <span className={`block h-[3px] w-[3px] rounded-full ${done ? "bg-gray-200" : marked ? "bg-gray-400" : "bg-gray-600"}`} />
                ) : null
              ) : (
                n
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
