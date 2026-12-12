/**
 * The home's pull-to-refresh gesture rules (src/components/PullToRefresh.tsx),
 * pure so scripts can check them. Distances in CSS px.
 */

/** Released past this pull distance (after resistance), the home refreshes. */
export const PTR_THRESHOLD_PX = 64;
/** Where the content rests while the refresh runs (the spinner's room). */
export const PTR_HOLD_PX = 44;
/** The spinner shows at least this long, so a quick refresh doesn't flash. */
export const PTR_MIN_SPIN_MS = 400;
/** The pull never stretches further than this. */
export const PTR_MAX_PX = 140;
/** Movement smaller than this (either axis) doesn't decide the gesture yet. */
export const PTR_SLOP_PX = 6;

/**
 * What the first movement of a touch that started at the top means: "pull"
 * when it is mostly downward and the page is (still) at the very top;
 * "none" when it is sideways (a row scrolling), upward, or the page has
 * scrolled; "wait" while it is too small to tell.
 */
export function pullIntent(dx: number, dy: number, scrollY: number): "pull" | "none" | "wait" {
  if (Math.abs(dx) < PTR_SLOP_PX && Math.abs(dy) < PTR_SLOP_PX) return "wait";
  if (scrollY > 0) return "none";
  return dy > 0 && dy > Math.abs(dx) * 1.5 ? "pull" : "none";
}

/**
 * The finger's downward travel → how far the content moves: resistance
 * from the start (70%), easing off toward PTR_MAX_PX. The threshold is
 * reached at about 122 px of travel.
 */
export function pullDistance(dy: number): number {
  if (dy <= 0) return 0;
  return PTR_MAX_PX * (1 - Math.exp(-(dy * 0.7) / PTR_MAX_PX));
}
