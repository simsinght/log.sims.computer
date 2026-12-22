/**
 * Where a profile card's backdrop posters go (pure; ./card.tsx draws them):
 * six spots in a loose, overlapping cluster around and behind the name,
 * handle and avatar, slightly tilted, fully on the card, clear of the mark.
 * The words and the avatar keep their places and are drawn on top; a scrim
 * and low opacity keep the text readable. Each poster is drawn once, at
 * most six (never busier than six). Which spots fewer posters take is fixed
 * per count (SPOTS_FOR), chosen to balance the card; the first poster always
 * sits behind the name. No imports, for scripts/profile-preview-check.ts.
 */

/** A spot: its left, top, width (the poster is 2:3) and tilt in degrees. */
export interface Slot {
  x: number;
  y: number;
  w: number;
  rot: number;
}

// Six posters take these in this order.
export const SLOTS: readonly Slot[] = [
  { x: 560, y: 150, w: 180, rot: -4 }, // behind the name
  { x: 30, y: 300, w: 170, rot: -5 }, // left, behind the avatar's edge
  { x: 1010, y: 360, w: 160, rot: -6 }, // right, low
  { x: 300, y: 40, w: 160, rot: 5 }, // top, over the avatar
  { x: 740, y: 330, w: 170, rot: 6 }, // under the handle
  { x: 760, y: 20, w: 160, rot: -5 }, // top right of the name
];

/** The spots (indexes into SLOTS) for 0..6 posters, in poster order. */
export const SPOTS_FOR: readonly (readonly number[])[] = [
  [],
  [0],
  [0, 2],
  [0, 2, 1],
  [0, 2, 1, 3],
  [0, 2, 1, 3, 5],
  [0, 1, 2, 3, 4, 5],
];

/** The spots for `n` posters, one each (at most six), in poster order. */
export function spreadSlots(n: number): Slot[] {
  return SPOTS_FOR[Math.max(0, Math.min(n, SLOTS.length))].map((i) => SLOTS[i]);
}
