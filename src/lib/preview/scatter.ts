/**
 * Where a profile card's backdrop posters go (pure; ./card.tsx draws them):
 * fourteen fixed spots round the card's edges, clear of the mark, the
 * avatar and the name, and which of them a given number of posters takes.
 * Each poster is drawn once; with fewer posters than spots, the spots are
 * picked to spread evenly round the card (farthest-point order from a fixed
 * start), so the same number of posters always lands in the same places.
 * No imports, for scripts/profile-preview-check.ts.
 */

/** A spot: its left, top, width (the poster is 2:3) and tilt in degrees. */
export interface Slot {
  x: number;
  y: number;
  w: number;
  rot: number;
}

// Hand-placed, sizes varied, slightly tilted.
export const SLOTS: readonly Slot[] = [
  { x: 250, y: 18, w: 72, rot: -6 },
  { x: 420, y: -36, w: 96, rot: 4 },
  { x: 600, y: 30, w: 64, rot: -3 },
  { x: 760, y: -20, w: 88, rot: 7 },
  { x: 930, y: 40, w: 70, rot: -5 },
  { x: 1080, y: -10, w: 100, rot: 3 },
  { x: 1110, y: 190, w: 76, rot: -7 },
  { x: 1050, y: 400, w: 90, rot: 5 },
  { x: 880, y: 470, w: 72, rot: -4 },
  { x: 690, y: 500, w: 98, rot: 6 },
  { x: 500, y: 460, w: 66, rot: -6 },
  { x: 330, y: 520, w: 86, rot: 3 },
  { x: 120, y: 500, w: 74, rot: -5 },
  { x: -24, y: 380, w: 92, rot: 6 },
];

// The first spot taken: the top right corner.
const START = 5;

function centre(s: Slot): [number, number] {
  return [s.x + s.w / 2, s.y + (s.w * 1.5) / 2];
}

/**
 * The order spots are taken in: each next one the farthest from those
 * already taken (ties: the lower index). Computed once.
 */
export const SPREAD_ORDER: readonly number[] = (() => {
  const order = [START];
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
