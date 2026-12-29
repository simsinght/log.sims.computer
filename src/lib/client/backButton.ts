/**
 * The floating Back button (src/components/BackButton.tsx): where it shows
 * and whether Back has a page of ours to go back to. Pure, so
 * scripts/back-button-check.ts can run it without a browser.
 */

/** Where the button sits: just under the wordmark, overlapping the header
 *  row's lower edge ("under"), or over the wordmark, which then hides
 *  ("cover"). */
export type BackPlacement = "under" | "cover";
export const BACK_PLACEMENT: BackPlacement = "under";

// No button: the home (signed out, the sign-in screen) has nothing to go
// back to; /search is a full-screen view with its own Close; /welcome is
// the one-time first-run screen; /install (signed out, no header) starts
// its text where the button would sit.
const NO_BACK = new Set(["/", "/search", "/welcome", "/install"]);

export function backButtonShown(pathname: string): boolean {
  return !NO_BACK.has(pathname);
}

type NavigationLike = { canGoBack?: boolean } | undefined;
type HistoryLike = { length: number };

/**
 * True when Back lands on a page of ours. The Navigation API's `canGoBack`
 * counts only this tab's same-origin entries before the current one, so a
 * page opened from a shared link, a fresh launch of the installed app or a
 * return from the OAuth sign-in (another origin in between) has none, where
 * `history.length` would count the other site's pages too. Without the API
 * (older browsers), `history.length > 1`, as before.
 */
export function hasInAppHistory(
  nav: NavigationLike = (globalThis as { navigation?: { canGoBack?: boolean } }).navigation,
  history: HistoryLike = window.history,
): boolean {
  if (nav && typeof nav.canGoBack === "boolean") return nav.canGoBack;
  return history.length > 1;
}
