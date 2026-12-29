/**
 * The floating Back button (src/components/BackButton.tsx): where it shows
 * and whether Back has a page of ours to go back to. Pure, so
 * scripts/back-button-check.ts can run it without a browser.
 */

import { entryIndex } from "./historyIndex.ts";

/** Where the button sits: just under the wordmark, overlapping the header
 *  row's lower edge ("under"), or over the wordmark, which then hides
 *  ("cover"). */
export type BackPlacement = "under" | "cover";
export const BACK_PLACEMENT: BackPlacement = "cover";

// No button: the home (signed out, the sign-in screen) has nothing to go
// back to; /search is a full-screen view with its own Close; /welcome is
// the one-time first-run screen; /install (signed out, no header) starts
// its text where the button would sit.
const NO_BACK = new Set(["/", "/search", "/welcome", "/install"]);

export function backButtonShown(pathname: string): boolean {
  return !NO_BACK.has(pathname);
}

/**
 * True when the entry before this one is a page of ours, so Back can be a
 * real history back (src/lib/client/historyIndex.ts keeps the count in
 * history.state). A page opened from a shared link, a fresh launch or a
 * full page load (the return from sign-in) has none.
 */
export function hasInAppHistory(state: unknown = window.history.state): boolean {
  return (entryIndex(state) ?? 0) > 0;
}
