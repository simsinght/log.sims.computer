/**
 * Who may read GET /api/metrics: the owner's signed-in session
 * (TVLOG_OWNER_DID, the same owner the tiers know), or a request carrying
 * `Authorization: Bearer <TVLOG_METRICS_TOKEN>` — for an operator that must
 * never use the owner's account. The token path is off while the variable is
 * unset (or shorter than MIN_TOKEN_LENGTH). Everyone else gets a 404, so the
 * endpoint doesn't announce itself.
 *
 * Pure (no env reads, no session): scripts/metrics-check.ts tests it as is.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const MIN_TOKEN_LENGTH = 16;

/** Constant-time string equality (hashes first, so lengths don't leak either). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** The configured token, or null when the token path is disabled. */
export function usableToken(raw: string | null | undefined): string | null {
  const t = raw?.trim();
  return t && t.length >= MIN_TOKEN_LENGTH ? t : null;
}

export function bearerFrom(header: string | null | undefined): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m ? m[1] : null;
}

export type MetricsAccess = "owner" | "token" | null;

export function metricsAccess(opts: {
  authorization: string | null | undefined;
  sessionDid: string | null | undefined;
  ownerDid: string;
  token: string | null | undefined;
}): MetricsAccess {
  const token = usableToken(opts.token);
  const presented = bearerFrom(opts.authorization);
  if (token && presented && safeEqual(presented, token)) return "token";
  if (opts.sessionDid && opts.ownerDid && opts.sessionDid === opts.ownerDid) return "owner";
  return null;
}
