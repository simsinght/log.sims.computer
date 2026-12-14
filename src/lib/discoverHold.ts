/**
 * Press and hold on a Discover poster (src/components/DiscoverRow.tsx): the
 * gesture, apart from React and the DOM so scripts/discover-check.ts can
 * drive it with a fake clock.
 *
 * A primary pointer held still for HOLD_MS fires `onHold`; moving more
 * than MOVE_SLOP_PX from where it went down (the row scrolling under the
 * finger), lifting it early, or a pointercancel (the browser took the
 * touch for its own scroll) abandons it. The click that ends a hold that
 * fired is to be swallowed (`up()` says so): a hold never also opens the
 * show. Nothing here prevents defaults, so taps and the row's native
 * scroll are untouched.
 *
 * Pure, erasable TS with no imports, for Node's strip-types.
 */

/** How long a still press takes to become a hold. */
export const HOLD_MS = 450;
/** A pointer that moves further than this (CSS px) is scrolling, not holding. */
export const MOVE_SLOP_PX = 8;

export interface HoldTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface HoldTracker {
  /** pointerdown. Only a primary press counts (a mouse's left button; any touch or pen). */
  down(x: number, y: number, pointerType: string, button: number): void;
  /** pointermove: past the slop, the hold is abandoned. */
  move(x: number, y: number): void;
  /** pointerup: true when this press became a hold (swallow the click that follows). */
  up(): boolean;
  /** pointercancel, pointerleave, scroll, unmount: abandon. */
  cancel(): void;
  /** Whether a press is being timed. */
  pending(): boolean;
}

export function createHoldTracker(onHold: () => void, timers: HoldTimers): HoldTracker {
  let timer: unknown = null;
  let start: { x: number; y: number } | null = null;
  let fired = false;
  const stop = () => {
    if (timer !== null) timers.clear(timer);
    timer = null;
    start = null;
  };
  return {
    down(x, y, pointerType, button) {
      stop();
      fired = false;
      if (pointerType === "mouse" && button !== 0) return;
      start = { x, y };
      timer = timers.set(() => {
        timer = null;
        start = null;
        fired = true;
        onHold();
      }, HOLD_MS);
    },
    move(x, y) {
      if (!start) return;
      if (Math.hypot(x - start.x, y - start.y) > MOVE_SLOP_PX) stop();
    },
    up() {
      stop();
      const was = fired;
      fired = false;
      return was;
    },
    cancel() {
      stop();
      fired = false;
    },
    pending() {
      return timer !== null;
    },
  };
}

/** The keys that open a focused poster's hide state: the context-menu key, or Shift+F10. */
export function isMenuKey(e: { key: string; shiftKey: boolean }): boolean {
  return e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
}
