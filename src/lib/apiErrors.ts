/**
 * The one way tvlog API routes answer when something upstream (the user's
 * PDS, a permissioned space, TMDB) fails.
 *
 * Never 502 or 504. tvlog is served through Cloudflare, and Cloudflare
 * replaces an origin's 502 / 504 with its own branded HTML error page ("If
 * the error page is Cloudflare-branded, the 502 or 504 came from your origin
 * web server": https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-502-504/),
 * so the JSON body, and the message the UI would show, never reaches the
 * browser (seen in production: "502: Bad gateway", server: cloudflare,
 * retry-after: 60, and the log sheet could only say "Failed to log"). 520-527
 * and 530 are Cloudflare's own. An origin 503 or 429 passes through with its
 * body (Cloudflare's 503 page tells "your origin generated the 503 directly"
 * by the origin's own body: https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-503/),
 * unless a zone sets custom error pages / Custom Errors rules, which this one
 * doesn't. So:
 *
 *   - the PDS limiting this account's writes (RateLimitedError from
 *     src/lib/atproto/write.ts): 429, the plain message the UI shows
 *     verbatim, and Retry-After when the reset time is known;
 *   - a write this session's token isn't granted (signed in before the lists
 *     moved to tvlog's own records, src/lib/atproto/scopes.ts
 *     ReauthRequiredError, or the PDS's own scope refusal): 403 with
 *     `reauth: true` and the X-Tvlog-Reauth header, which the app turns
 *     into its one-tap "sign in again" prompt (ReauthPrompt);
 *   - anything else upstream: 503 "unavailable, try again" with the message.
 */

export const REAUTH_HEADER = "X-Tvlog-Reauth";
export const REAUTH_MESSAGE = "tvlog was updated. Sign in again to keep your lists in sync.";
// A plain web Response (what NextResponse extends; route handlers take
// either), and a relative .ts import, so scripts/rate-limit-check.ts can load
// this module under Node.
import { isReauthError } from "./atproto/scopes.ts";
import {
  isRateLimitedError,
  rateLimitMessage,
  rateLimitResetAt,
  retryAfterSeconds,
} from "./atproto/writeBudget.ts";

export const UPSTREAM_FALLBACK_MESSAGE =
  "Your account's server didn't answer. Try again in a moment.";

export interface UpstreamErrorOptions {
  // Shown instead of the error's own message (e.g. "TMDB request failed").
  message?: string;
}

/** The JSON body and status for an upstream failure (see the header). */
export function upstreamErrorBody(
  err: unknown,
  opts: UpstreamErrorOptions = {},
): {
  status: 403 | 429 | 503;
  body: { error: string; retryAfter?: number; reauth?: true };
  retryAfter: number | null;
} {
  if (isReauthError(err)) {
    return { status: 403, body: { error: REAUTH_MESSAGE, reauth: true }, retryAfter: null };
  }
  const resetAt = rateLimitResetAt(err);
  if (resetAt !== undefined || isRateLimitedError(err)) {
    const reset = resetAt ?? null;
    const retryAfter = retryAfterSeconds(reset);
    return {
      status: 429,
      body: { error: rateLimitMessage(reset), ...(retryAfter !== null ? { retryAfter } : {}) },
      retryAfter,
    };
  }
  const message =
    opts.message ?? (err instanceof Error && err.message ? err.message : UPSTREAM_FALLBACK_MESSAGE);
  return { status: 503, body: { error: message }, retryAfter: null };
}

/** The response for an upstream failure: 429 for a rate limit, else 503. */
export function upstreamError(err: unknown, opts: UpstreamErrorOptions = {}): Response {
  const { status, body, retryAfter } = upstreamErrorBody(err, opts);
  const headers: Record<string, string> = {};
  if (retryAfter !== null) headers["Retry-After"] = String(retryAfter);
  if (body.reauth) headers[REAUTH_HEADER] = "1";
  return Response.json(body, { status, headers });
}
