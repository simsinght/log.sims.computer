/**
 * The first-sign-up welcome (/welcome): "People you know are here", a list
 * of the new account's Bluesky follows who are already on tvlog, with
 * Follow all. Relative imports only, so scripts/welcome-check.ts loads it.
 *
 * Who sees it: only an account's FIRST sign-in to this server, decided at
 * the end of sign-in (OAuth callback, app-password sign-in) BEFORE the
 * account is recorded: not in accounts-seen.json (every account that has
 * signed in here, seeded from the index on first run) and not in the
 * appview's accounts. The answer rides in the session cookie (`welcome`),
 * so it survives the OAuth round trip; the home sends a session with it to
 * /api/welcome/start, which clears it (never twice) and allows one list read
 * for a few minutes (`welcomeUntil`).
 *
 * The list read is the opt-in moment (the screen says "From your Bluesky
 * follows."): the server reads the public follows once, keeps only tvlog
 * members not already followed, and discards the stored list at once;
 * the account is NOT opted in to ongoing suggestions unless they then
 * follow someone from it (Follow all, or a chip), which opts in. Nobody
 * found, a read that can't finish in time, or Skip: home, not opted in.
 */

/** Is this sign-in the account's first here? (Decided before it is recorded.) */
export function isFirstSignIn(o: { seenBefore: boolean; indexed: boolean; refused: boolean }): boolean {
  return !o.seenBefore && !o.indexed && !o.refused;
}

/** How long after the welcome starts its one list read is allowed. */
export const WELCOME_READ_WINDOW_MS = 10 * 60_000;

/** The list read's budget; past it the screen falls through to home. */
export const WELCOME_READ_MS = 4_000;

/** At most this many people listed (the rest as "+N more"). */
export const WELCOME_LIST_MAX = 50;

/** May /api/welcome read the list now? (Started, within the window.) */
export function welcomeReadAllowed(until: number | undefined, now: number): boolean {
  return typeof until === "number" && now <= until;
}
