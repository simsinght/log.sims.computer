/**
 * Drag to choose in the hold menu (src/components/HoldMenu.tsx): the finger
 * that held something down until the menu opened can slide onto a row and
 * lift there to pick it, as in an iOS context menu. Apart from React and the
 * DOM so scripts/hold-drag-check.ts can drive it.
 *
 * A row under the finger is highlighted, and a lift on it picks it, only
 * once the drag is "armed": the finger has moved DRAG_ARM_PX from where it
 * was when the menu opened, or it has come onto a row from outside every
 * row. So a menu that happens to open under a still finger, or a twitch,
 * never picks anything. A lift anywhere else (or before arming) picks
 * nothing and leaves the menu open for a normal tap.
 *
 * Pure, erasable TS with no imports, for Node's strip-types.
 */

/** How far (CSS px) the finger must move after the menu opens before a lift picks. */
export const DRAG_ARM_PX = 10;

export interface DragPick {
  /** A move to (x, y), over row `row` (an index) or none (null). Answers the row to highlight. */
  move(x: number, y: number, row: number | null): number | null;
  /** The finger lifted over `row` (or none). Answers the row to activate, or null for none. */
  lift(row: number | null): number | null;
}

/**
 * `origin`: where the finger was when the menu opened, when known; else the
 * first move's position stands in for it. `startRow`: the row under the
 * finger at that moment, if any (null when it was outside every row).
 */
export function createDragPick(origin: { x: number; y: number } | null, startRow: number | null = null): DragPick {
  let from = origin;
  let armed = false;
  let wasOutside = startRow === null && origin !== null;
  return {
    move(x, y, row) {
      if (!from) from = { x, y };
      if (!armed && Math.hypot(x - from.x, y - from.y) >= DRAG_ARM_PX) armed = true;
      if (row === null) wasOutside = true;
      else if (wasOutside) armed = true;
      return armed ? row : null;
    },
    lift(row) {
      return armed ? row : null;
    },
  };
}
