/**
 * Why restoring a signed-in OAuth session failed, as a fixed class name, and
 * whether that means the session is gone (sign the person out) or the
 * failure is passing (keep the cookie, show "try again").
 *
 * The OAuth client deletes the stored session itself for the "gone" classes
 * (@atproto/oauth-client's SessionGetter deleteOnError: TokenRefreshError,
 * TokenRevokedError, TokenInvalidError, AuthMethodUnsatisfiableError and
 * TypeError), so a cookie kept after one of those would only fail again.
 * Everything else (the PDS or authorization server unreachable, timing out,
 * answering 5xx) leaves the stored session in place: clearing the cookie then
 * signed people out over a blip.
 *
 * Classes are matched by the error classes the caller passes (the instances
 * the OAuth client actually throws) and, as a fallback, by shape, so this
 * file has no imports and loads under Node's strip-types for
 * scripts/session-restore-check.ts. Names only: never a message, DID or URL.
 */

export const RESTORE_FAILURE_KINDS = [
  "refresh_refused", // the authorization server refused the refresh (invalid_grant)
  "revoked", // the token was revoked
  "deleted", // no stored session (deleted, never stored, or wiped)
  "invalid", // the stored session can't be used (malformed, auth method gone)
  "transient_network", // unreachable, timeout, connection reset, DNS
  "transient_5xx", // the server answered 5xx
  "other", // anything else: kept, treated as passing
] as const;
export type RestoreFailureKind = (typeof RESTORE_FAILURE_KINDS)[number];

const GONE = new Set<RestoreFailureKind>(["refresh_refused", "revoked", "deleted", "invalid"]);

/** True when the session behind the cookie no longer exists: sign out. */
export function sessionIsGone(kind: RestoreFailureKind): boolean {
  return GONE.has(kind);
}

type ErrorClass = abstract new (...args: never[]) => Error;

export interface RestoreErrorClasses {
  TokenRefreshError?: ErrorClass;
  TokenRevokedError?: ErrorClass;
  TokenInvalidError?: ErrorClass;
}

const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

function is(err: unknown, cls: ErrorClass | undefined): boolean {
  return !!cls && err instanceof cls;
}

function ctorName(err: unknown): string {
  const c = (err as { constructor?: { name?: unknown } } | null)?.constructor;
  return typeof c?.name === "string" ? c.name : "";
}

function statusOf(err: unknown): number | null {
  const e = err as { status?: unknown; statusCode?: unknown } | null;
  for (const v of [e?.status, e?.statusCode]) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

function looksLikeNetwork(err: unknown): boolean {
  const e = err as { name?: unknown; code?: unknown; message?: unknown } | null;
  const name = typeof e?.name === "string" ? e.name : "";
  const code = typeof e?.code === "string" ? e.code : "";
  if (NETWORK_CODES.has(code)) return true;
  // The SSRF guard's errors (src/lib/net/safeFetch.ts) are named
  // "<Name>Timeout"; aborts and timeouts from fetch/undici.
  return /Timeout|AbortError|TimeoutError/.test(name);
}

/**
 * The class of a restore failure. Walks `cause` (a few levels) for the
 * network/5xx cases, since the client wraps some of them.
 */
export function classifyRestoreError(err: unknown, classes: RestoreErrorClasses = {}): RestoreFailureKind {
  if (is(err, classes.TokenRevokedError) || ctorName(err) === "TokenRevokedError") return "revoked";
  if (is(err, classes.TokenInvalidError) || ctorName(err) === "TokenInvalidError") return "invalid";
  if (is(err, classes.TokenRefreshError) || ctorName(err) === "TokenRefreshError") {
    const msg = (err as { message?: unknown }).message;
    return typeof msg === "string" && /deleted by another process/i.test(msg) ? "deleted" : "refresh_refused";
  }
  if (ctorName(err) === "AuthMethodUnsatisfiableError") return "invalid";
  // The client deletes the stored session on a TypeError (a malformed
  // record), so it is gone too.
  if (err instanceof TypeError) return "invalid";

  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur; depth++) {
    const status = statusOf(cur);
    if (status !== null && status >= 500) return "transient_5xx";
    if (looksLikeNetwork(cur)) return "transient_network";
    cur = (cur as { cause?: unknown }).cause;
  }
  return "other";
}

/**
 * Thrown by getAuthedAgent when the session could not be restored for a
 * passing reason: the cookie stays, the caller shows "try again".
 */
export class SessionUnavailableError extends Error {
  readonly kind: RestoreFailureKind;
  constructor(kind: RestoreFailureKind, options?: { cause?: unknown }) {
    super(`Session temporarily unavailable (${kind})`, options);
    this.name = "SessionUnavailableError";
    this.kind = kind;
  }
}

export function isSessionUnavailable(err: unknown): err is SessionUnavailableError {
  return err instanceof SessionUnavailableError || (err as { name?: unknown } | null)?.name === "SessionUnavailableError";
}
