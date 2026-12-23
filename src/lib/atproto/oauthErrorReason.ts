/**
 * What a log line may say about a failed OAuth sign-in step (authorize,
 * callback, session restore): one fixed reason string, plus the HTTP status
 * when the error carries one. Never the error's message: the OAuth client's
 * messages name the handle typed, the PDS, the issuer and the session's DID
 * ("Failed to resolve identity: alice.example.com", "PDS "https://…" not
 * protected by issuer …", "The session for "did:plc:…" is invalid"), and an
 * error_description is free text from the account's server.
 *
 * Reasons: identity-resolution, metadata, resolver (other OAuthResolverError),
 * oauth-response:<code> (the authorization server refused a request: PAR,
 * token), callback:<code | missing-state | unknown-state | missing-code |
 * issuer | other> (OAuthCallbackError; one wrapping another failure is
 * callback>…), token-refresh, token-revoked, token-invalid, auth-method,
 * par-unsupported, url-too-long, network, server-5xx, type-error, unknown.
 * Every <code> is one of OAUTH_ERROR_CODES or "other".
 *
 * Matched by class name (the client's classes don't all set `name`) and
 * shape, never by importing the SDK, so this file has no imports and loads
 * under Node's strip-types for scripts/auth-login-check.ts.
 */

/** OAuth 2 / PAR / DPoP error codes that may appear in a log line. */
export const OAUTH_ERROR_CODES: ReadonlySet<string> = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "unsupported_response_type",
  "invalid_scope",
  "access_denied",
  "server_error",
  "temporarily_unavailable",
  "invalid_request_uri",
  "invalid_request_object",
  "request_not_supported",
  "invalid_dpop_proof",
  "use_dpop_nonce",
  "invalid_token",
  "invalid_authorization_details",
  "login_required",
  "consent_required",
  "interaction_required",
  "account_selection_required",
]);

/** An OAuth error code (from an error, or a callback's ?error=) safe to log: known, else "other"; "none" when absent. */
export function oauthErrorCode(raw: unknown): string {
  if (raw === null || raw === undefined || raw === "") return "none";
  return typeof raw === "string" && OAUTH_ERROR_CODES.has(raw) ? raw : "other";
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

type Shape = { name?: unknown; code?: unknown; message?: unknown; status?: unknown; error?: unknown; cause?: unknown; params?: unknown };

function ctorName(err: unknown): string {
  const c = (err as { constructor?: { name?: unknown } } | null)?.constructor;
  return typeof c?.name === "string" ? c.name : "";
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function statusOf(err: unknown): number | undefined {
  const s = (err as Shape | null)?.status;
  return typeof s === "number" && Number.isFinite(s) ? s : undefined;
}

// Network or 5xx anywhere in the first few causes.
function transport(err: unknown): "network" | "server-5xx" | null {
  let cur: unknown = err;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth++) {
    const e = cur as Shape;
    if (NETWORK_CODES.has(str(e.code)) || /Timeout|AbortError|TimeoutError/.test(str(e.name))) return "network";
    if (str(e.name) === "TypeError" && /fetch failed/i.test(str(e.message))) return "network";
    const status = statusOf(cur);
    if (status !== undefined && status >= 500) return "server-5xx";
    cur = e.cause;
  }
  return null;
}

function is(err: unknown, name: string): boolean {
  return ctorName(err) === name || str((err as Shape | null)?.name) === name;
}

/** The fixed reason for a failed OAuth step (see the file comment). */
export function oauthErrorReason(err: unknown, depth = 0): string {
  if (!err || typeof err !== "object") return "unknown";
  const e = err as Shape;
  const message = str(e.message);

  if (is(err, "OAuthCallbackError")) {
    const params = e.params as { get?: (k: string) => string | null } | undefined;
    const code = typeof params?.get === "function" ? params.get("error") : null;
    if (code) return `callback:${oauthErrorCode(code)}`;
    if (e.cause && depth < 3) return `callback>${oauthErrorReason(e.cause, depth + 1)}`;
    if (/Missing "state"/i.test(message)) return "callback:missing-state";
    if (/Unknown authorization session/i.test(message)) return "callback:unknown-state";
    if (/Missing "code"/i.test(message)) return "callback:missing-code";
    if (/\biss(uer)?\b/i.test(message)) return "callback:issuer";
    return "callback:other";
  }
  if (is(err, "OAuthResponseError")) return `oauth-response:${oauthErrorCode(e.error)}`;
  if (is(err, "OAuthResolverError")) {
    const base = /resolve identity/i.test(message)
      ? "identity-resolution"
      : /metadata|issuer|authorization.server/i.test(message)
        ? "metadata"
        : "resolver";
    const t = transport(e.cause);
    return t ? `${base}:${t}` : base;
  }
  if (is(err, "IdentityResolverError") || is(err, "HandleResolverError") || is(err, "DidError")) return "identity-resolution";
  if (is(err, "TokenRefreshError")) return "token-refresh";
  if (is(err, "TokenRevokedError")) return "token-revoked";
  if (is(err, "TokenInvalidError")) return "token-invalid";
  if (is(err, "AuthMethodUnsatisfiableError")) return "auth-method";
  const t = transport(err);
  if (t) return t;
  if (/pushed authorization request/i.test(message)) return "par-unsupported";
  if (/Login URL too long/i.test(message)) return "url-too-long";
  if (err instanceof TypeError) return "type-error";
  return "unknown";
}

/** `{ reason, status? }` for a log line about a failed OAuth step. */
export function oauthErrorFields(err: unknown): { reason: string; status?: number } {
  const status = statusOf(err);
  return status === undefined ? { reason: oauthErrorReason(err) } : { reason: oauthErrorReason(err), status };
}
