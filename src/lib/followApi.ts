/**
 * How /api/follow answers a refused write (src/app/api/follow/route.ts).
 * Relative .ts imports only, so scripts/follow-check.ts loads it under Node.
 *
 * A token granted before follows existed (src/lib/atproto/scopes.ts
 * scopeCanFollow, or the PDS's own "Missing required scope"): 403 with
 * `reauth: true` but WITHOUT the X-Tvlog-Reauth header, which is what would
 * raise the app's global "tvlog was updated" card (ReauthPrompt). Only the
 * Follow button asks for the sign-in. Anything else: the usual upstream
 * answer (429 for the PDS's rate limit, 503 otherwise).
 */
import { upstreamError } from "./apiErrors.ts";
import { isReauthError } from "./atproto/scopes.ts";

export const REAUTH_FOLLOW_MESSAGE = "Sign in again to follow people on tvlog.";

export function followErrorResponse(err: unknown): Response {
  if (isReauthError(err)) {
    return Response.json({ error: REAUTH_FOLLOW_MESSAGE, reauth: true }, { status: 403 });
  }
  return upstreamError(err);
}
