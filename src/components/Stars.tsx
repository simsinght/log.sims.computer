"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { StarIcon } from "@/components/ui/icons/StarIcon";
import { MAX_RATING, MIN_RATING, starsLabel } from "@/lib/ratings";

// Neutral like the rest of the app (only posters bring colour): lit stars in
// the text colour, unlit ones in the grey of the heart's outline.
export const STAR_ON = "text-foreground";
export const STAR_OFF = "text-gray-500";

/**
 * Five stars drawn for a rating of 0-10 (0: none lit; 7: three and a half).
 * Each star is the outline with the filled star clipped over it, so a half
 * star is the left half filled. Decorative: callers label it.
 */
export function StarRow({ value, size, gap = 2 }: { value: number; size: number; gap?: number }) {
  return (
    <span className="flex" style={{ gap }} aria-hidden="true">
      {[1, 2, 3, 4, 5].map((i) => {
        const fill = Math.max(0, Math.min(2, value - (i - 1) * 2)) / 2;
        return (
          <span key={i} className="relative block shrink-0" style={{ width: size, height: size }}>
            <StarIcon size={size} className={`absolute inset-0 block ${STAR_OFF}`} />
            {fill > 0 && (
              <span className="absolute inset-y-0 left-0 block overflow-hidden" style={{ width: `${fill * 100}%` }}>
                <StarIcon filled size={size} className={`block ${STAR_ON}`} />
              </span>
            )}
          </span>
        );
      })}
    </span>
  );
}

/**
 * The rating input: five stars with halves. A tap on a star's left half sets
 * that half star, on its right half the whole star; a drag along the row
 * follows the finger (pointer capture, so it keeps tracking past the row's
 * ends, up to five). No stars (0) is reachable on the stars themselves: a
 * drag left past the first star, or a tap on the value already lit (the
 * half that is lit: the other half of that star is a different value).
 * Keyboard: arrows move half a star (Left from half a star is none),
 * Home / End go to none / five, Backspace / Delete clear. A slider for
 * assistive tech (0 - 5 stars).
 */
export function StarInput({
  value,
  onChange,
  label,
  size = 40,
}: {
  // 0 (none yet) or 1-10.
  value: number;
  onChange: (next: number) => void;
  label: string;
  size?: number;
}) {
  const row = useRef<HTMLDivElement | null>(null);
  const dragging = useRef<number | null>(null);
  // A press that began on the lit value: a tap clears it, unless it moves.
  const clearOnUp = useRef(false);

  function at(clientX: number): number {
    const r = row.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return value;
    // Left of the first star: none.
    if (clientX < r.left) return 0;
    // Each star owns its own width plus the gap after it; its left half is
    // the half star.
    const pitch = r.width / 5;
    const x = clientX - r.left;
    const star = Math.max(0, Math.min(4, Math.floor(x / pitch)));
    const within = (x - star * pitch) / (pitch - Math.round(size / 5) * 0.8);
    return Math.max(MIN_RATING, Math.min(MAX_RATING, star * 2 + (within < 0.5 ? 1 : 2)));
  }

  function onPointerDown(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    dragging.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // the pointer is gone already
    }
    const next = at(e.clientX);
    clearOnUp.current = value > 0 && next === value;
    if (next !== value) onChange(next);
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (dragging.current !== e.pointerId) return;
    const next = at(e.clientX);
    if (next !== value) {
      clearOnUp.current = false;
      onChange(next);
    }
  }
  function onPointerEnd(e: PointerEvent<HTMLDivElement>) {
    if (dragging.current !== e.pointerId) return;
    dragging.current = null;
    if (clearOnUp.current && e.type === "pointerup") onChange(0);
    clearOnUp.current = false;
  }
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (step !== undefined) {
      e.preventDefault();
      const next = (value || 0) + step;
      onChange(next < MIN_RATING ? 0 : Math.min(MAX_RATING, next));
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      onChange(e.key === "Home" ? 0 : MAX_RATING);
    } else if ((e.key === "Backspace" || e.key === "Delete") && value) {
      e.preventDefault();
      onChange(0);
    }
  }

  return (
    <div
      ref={row}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={5}
      aria-valuenow={value / 2}
      aria-valuetext={value ? `${starsLabel(value)} stars` : "Not rated"}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onKeyDown={onKeyDown}
      // The row owns horizontal moves (a drag rates); vertical ones still scroll.
      className="touch-pan-y select-none rounded-lg py-1 outline-none [-webkit-tap-highlight-color:transparent] focus-visible:ring-2 focus-visible:ring-white/40"
      data-star-input
      data-no-sheet-drag
    >
      <StarRow value={value} size={size} gap={Math.round(size / 5)} />
    </div>
  );
}
