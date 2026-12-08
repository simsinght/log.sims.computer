/**
 * The one line under the home's Next up heading when there are no cards.
 * Pure, no imports (scripts/discover-check.ts loads it under strip-types).
 *
 *   - Any TV show on the viewer's TV Watchlist: point there.
 *   - "Import from Trakt" only for an account with no logs at all (shelved
 *     shows don't matter either way); not everyone comes from Trakt.
 */

// "none": nothing in progress at all; "stale": shows in progress, but none
// watched lately (see ./watchingRank); "caughtUp": recent shows, all caught up.
export type EmptyKind = "none" | "stale" | "caughtUp";

export const EMPTY_STATUS: Record<EmptyKind, string> = {
  none: "Nothing in progress.",
  // Six months: WATCHING_STALE_DAYS (180) in ./watchingRank.
  stale: "Nothing watched in six months.",
  caughtUp: "You're all caught up.",
};

/** A run of the line: plain text, or a link to the watchlist / Trakt import. */
export type EmptyPart =
  | { text: string }
  | { link: "watchlist" | "trakt"; text: string };

export function emptyKind(inProgressCount: number, recentCount: number): EmptyKind {
  return inProgressCount === 0 ? "none" : recentCount === 0 ? "stale" : "caughtUp";
}

export function emptyLine({
  kind,
  hasWatchlist,
  hasLogs,
}: {
  kind: EmptyKind;
  hasWatchlist: boolean;
  hasLogs: boolean;
}): EmptyPart[] {
  if (!hasLogs) {
    // Nothing logged yet: what this space is for, and the ways in. (Without
    // logs nothing is "recent", so the status would only ever be "none" or a
    // shelf-only "stale"; this says more.)
    return hasWatchlist
      ? [
          { link: "watchlist", text: "Start from your watchlist" },
          { text: ", or " },
          { link: "trakt", text: "import from Trakt" },
          { text: "." },
        ]
      : [{ text: "Episodes you log show up here. " }, { link: "trakt", text: "Import from Trakt" }];
  }
  const parts: EmptyPart[] = [{ text: EMPTY_STATUS[kind] }];
  if (hasWatchlist) parts.push({ text: " " }, { link: "watchlist", text: "Pick from your watchlist" });
  return parts;
}
