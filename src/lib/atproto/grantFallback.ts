/**
 * Every sign-in asks for the full grant up front (the spaces client: the
 * public-repo collections plus the space grants friends-only and private
 * notes need), and falls back to the basic grant (the default client) when
 * the account's authorization server won't take it, so nobody is left unable
 * to sign in over notes permissions.
 *
 * How a refusal surfaces (checked Dec 2026 against bsky.social,
 * pds.sims.computer, blacksky.app, eurosky.social and selfhosted.social):
 * a permission set the server can't resolve is refused at the pushed
 * authorization request, before anyone leaves tvlog, as
 * `invalid_scope` ("Unable to resolve Lexicon schema …" / "Unable to retrieve
 * permission sets"). That is caught where the sign-in starts. A server that
 * accepts the request but fails later redirects back to the callback with an
 * `error` (for example `invalid_scope` or `server_error`); the callback then
 * starts the same sign-in again with the basic grant. A person who presses
 * "Deny" (`access_denied`) is not retried.
 *
 * No imports: loads under Node's strip-types for scripts/grant-fallback-check.ts.
 */

/** Errors from the authorization request that mean "not this grant". */
export function isGrantRefusal(err: unknown): boolean {
  const e = err as { error?: unknown } | null;
  return e?.error === "invalid_scope";
}

/** Callback `error` values worth one retry with the basic grant. */
export const CALLBACK_RETRY_ERRORS: ReadonlySet<string> = new Set([
  "invalid_scope",
  "server_error",
  "temporarily_unavailable",
]);

export type SpacesIntent = "spaces" | "default";

/**
 * Carried through the OAuth state (the SDK's appState, kept server-side):
 * `full` whether this attempt asked for the full grant; `retry` what was
 * typed to start it (handle, DID or server URL), for the basic-grant retry;
 * `intent` the client the account's own setup calls for (a diary or notes in
 * a space, or a spaces host): what "spaces client" used to mean before every
 * sign-in used it (privateNotes.ts repoNotesRoute).
 */
export interface SignInState {
  full: boolean;
  retry?: string;
  intent: SpacesIntent;
}

const PREFIX = "tvlog1:";

export function encodeSignInState(s: SignInState): string {
  return PREFIX + JSON.stringify({ f: s.full ? 1 : 0, r: s.retry, i: s.intent === "spaces" ? "s" : "d" });
}

export function decodeSignInState(raw: string | null | undefined): SignInState | null {
  if (typeof raw !== "string" || !raw.startsWith(PREFIX)) return null;
  try {
    const o = JSON.parse(raw.slice(PREFIX.length)) as { f?: unknown; r?: unknown; i?: unknown };
    return {
      full: o.f === 1,
      retry: typeof o.r === "string" && o.r.length > 0 && o.r.length <= 512 ? o.r : undefined,
      intent: o.i === "s" ? "spaces" : "default",
    };
  } catch {
    return null;
  }
}

/**
 * Whether a callback that came back with `error` should start the same
 * sign-in again with the basic grant: only a full-grant attempt, only for the
 * listed errors, never in the middle of a grant upgrade (which is for the
 * full grant), and only when we know what to sign in with.
 */
export function shouldRetryBasic(
  error: string | null,
  state: SignInState | null,
  upgrading: boolean,
): state is SignInState & { retry: string } {
  return !!error && CALLBACK_RETRY_ERRORS.has(error) && !!state?.full && !!state.retry && !upgrading;
}
