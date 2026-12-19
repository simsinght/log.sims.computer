/**
 * Where a profile card's backdrop posters go (pure; ./card.tsx draws them):
 * eight spots in a loose, overlapping cluster around and behind the name,
 * handle and avatar, slightly tilted, fully on the card, clear of the mark.
 * The words and the avatar keep their places and are drawn on top; a scrim
 * and low opacity keep the text readable. Each poster is drawn once; with
 * fewer posters than spots, the spots are taken in farthest-point order
 * from the one behind the name, so they spread evenly and the same number
 * of posters always lands in the same places.
 * No imports, for scripts/profile-preview-check.ts.
 */

/** A spot: its left, top, width (the poster is 2:3) and tilt in degrees. */
export interface Slot {
  x: number;
  y: number;
  w: number;
  rot: number;
}

// Index 0 (behind the name) is taken first.
export const SLOTS: readonly Slot[] = [
  { x: 560, y: 150, w: 180, rot: -4 },
  { x: 900, y: 190, w: 180, rot: 5 },
  { x: 30, y: 300, w: 170, rot: -5 },
  { x: 740, y: 330, w: 170, rot: 6 },
  { x: 420, y: 330, w: 160, rot: 4 },
  { x: 1010, y: 360, w: 160, rot: -6 },
  { x: 300, y: 40, w: 160, rot: 5 },
  { x: 760, y: 20, w: 160, rot: -5 },
];

function centre(s: Slot): [number, number] {
  return [s.x + s.w / 2, s.y + (s.w * 1.5) / 2];
}

/**
 * The order spots are taken in: the first, then each next one the farthest
 * from those already taken (ties: the lower index).
 */
export const SPREAD_ORDER: readonly number[] = (() => {
  const order = [0];
  const pts = SLOTS.map(centre);
  while (order.length < SLOTS.length) {
    let best = -1;
    let bestD = -1;
    for (let i = 0; i < SLOTS.length; i++) {
      if (order.includes(i)) continue;
      const d = Math.min(...order.map((j) => Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1])));
      if (d > bestD) {
        bestD = d;
        best = i;
      }
    }
    order.push(best);
  }
  return order;
})();

/** The spots for `n` posters, one each (at most all of them), in poster order. */
export function spreadSlots(n: number): Slot[] {
  return SPREAD_ORDER.slice(0, Math.max(0, Math.min(n, SLOTS.length))).map((i) => SLOTS[i]);
}
