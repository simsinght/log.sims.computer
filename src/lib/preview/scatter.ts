/**
 * Where a profile card's backdrop posters go (pure; ./card.tsx draws them):
 * a loose row of eight spots running across behind the name and handle,
 * slightly overlapping and tilted, fully on the card; the last two sit
 * behind the avatar (drawn on top). The words and the avatar keep their
 * places; a scrim and low opacity keep the text readable over them. Each
 * poster is drawn once, filling the row from the left (the first behind the
 * name's start), so the same posters always land in the same places.
 * No imports, for scripts/profile-preview-check.ts.
 */

/** A spot: its left, top, width (the poster is 2:3) and tilt in degrees. */
export interface Slot {
  x: number;
  y: number;
  w: number;
  rot: number;
}

// Behind the words, left to right, then behind the avatar.
export const SLOTS: readonly Slot[] = [
  { x: 420, y: 185, w: 160, rot: -3 },
  { x: 545, y: 200, w: 160, rot: 4 },
  { x: 670, y: 180, w: 160, rot: -5 },
  { x: 795, y: 205, w: 160, rot: 3 },
  { x: 920, y: 185, w: 160, rot: -4 },
  { x: 1030, y: 200, w: 160, rot: 5 },
  { x: 170, y: 190, w: 160, rot: 4 },
  { x: 295, y: 200, w: 160, rot: -4 },
];

/** The order spots are taken in: the row from the left. */
export const SPREAD_ORDER: readonly number[] = SLOTS.map((_, i) => i);

/** The spots for `n` posters, one each (at most all of them), in poster order. */
export function spreadSlots(n: number): Slot[] {
  return SPREAD_ORDER.slice(0, Math.max(0, Math.min(n, SLOTS.length))).map((i) => SLOTS[i]);
}
