/**
 * Where a profile card's backdrop posters go (pure; ./card.tsx draws them):
 * eight fixed spots round the card's edges, clear of the mark, the avatar
 * and the name (a corner may tuck under the scrim), and which of them a given number of posters takes.
 * Each poster is drawn once; with fewer posters than spots, the spots are
 * picked to spread evenly round the card (farthest-point order from the
 * top right corner), so the same number of posters always lands in the same places.
 * No imports, for scripts/profile-preview-check.ts.
 */

/** A spot: its left, top, width (the poster is 2:3) and tilt in degrees. */
export interface Slot {
  x: number;
  y: number;
  w: number;
  rot: number;
}

// Hand-placed, 160-190px wide, slightly tilted, some bleeding off the
// card's edges; index 0 (the top right corner) is taken first.
export const SLOTS: readonly Slot[] = [
  { x: 1000, y: -90, w: 190, rot: 5 },
  { x: -90, y: 210, w: 170, rot: -7 },
  { x: 560, y: 440, w: 180, rot: 4 },
  { x: 430, y: -170, w: 180, rot: -5 },
  { x: 1010, y: 330, w: 180, rot: -4 },
  { x: 160, y: 480, w: 170, rot: 6 },
  { x: 720, y: -150, w: 170, rot: 6 },
  { x: 800, y: 470, w: 160, rot: -6 },
];

function centre(s: Slot): [number, number] {
  return [s.x + s.w / 2, s.y + (s.w * 1.5) / 2];
}

/**
 * The order spots are taken in: the first, then each next one the farthest
 * from those already taken (ties: the lower index).
 */
function spreadOrder(spots: readonly Slot[]): number[] {
  const order = spots.length ? [0] : [];
  const pts = spots.map(centre);
  while (order.length < spots.length) {
    let best = -1;
    let bestD = -1;
    for (let i = 0; i < spots.length; i++) {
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
}

export const SPREAD_ORDER: readonly number[] = spreadOrder(SLOTS);

/** The spots for `n` posters, one each (at most all of them), in poster order. */
export function spreadSlots(n: number): Slot[] {
  return SPREAD_ORDER.slice(0, Math.max(0, Math.min(n, SLOTS.length))).map((i) => SLOTS[i]);
}
