/**
 * How far the fixed bottom stack (FloatingNav's Home / Search / Profile /
 * Settings) must rise to stay on screen in the installed iPhone app.
 *
 * Why: after an external link (TMDB on Settings, a show's links) opens iOS's
 * in-app Safari sheet and the sheet is closed, WebKit can hand the standalone
 * app back a layout viewport taller than the screen. Fixed elements anchored
 * to the top (header, Back) stay right, but anything with `bottom:` is laid
 * out against the too-tall viewport's bottom edge, below the glass: Home
 * shows low, then sinks out of sight as the page scrolls, and stays gone on
 * every page until the app is relaunched (recording, 2026-12-31).
 *
 * The cure measures what is actually wrong instead of trusting the viewport:
 * `probeTop` is the client y of a zero-height `position:fixed; bottom:0`
 * probe (where WebKit really puts the bottom edge), and the screen's own size
 * (a hardware constant; standalone with viewport-fit=cover fills the screen,
 * client y 0 is its top edge) says where the visible bottom is. Anything past
 * it is the lift. Never in a browser tab (the screen there includes the
 * browser's own bars) and never negative, so a correct viewport, a window
 * smaller than the screen (iPad split view) or the on-screen keyboard (it
 * never changes the layout viewport or the screen) all give 0.
 *
 * Pure (no DOM): scripts/bottom-lift-check.ts loads it standalone.
 */
export type BottomLiftInput = {
  /** getBoundingClientRect().top of the fixed bottom:0 probe. */
  probeTop: number;
  /** screen.width / screen.height (iOS never swaps them on rotation). */
  screenWidth: number;
  screenHeight: number;
  landscape: boolean;
  standalone: boolean;
};

export function bottomLift({ probeTop, screenWidth, screenHeight, landscape, standalone }: BottomLiftInput): number {
  if (!standalone) return 0;
  if (![probeTop, screenWidth, screenHeight].every((n) => Number.isFinite(n) && n > 0)) return 0;
  const visibleBottom = landscape ? Math.min(screenWidth, screenHeight) : Math.max(screenWidth, screenHeight);
  const over = Math.round(probeTop - visibleBottom);
  // A pixel of rounding is not a fault.
  return over > 1 ? over : 0;
}
