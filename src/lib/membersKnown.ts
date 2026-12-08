/**
 * POST /api/members/known, the pure parts: the request's validation and the
 * local-match prefix. The search's Members scope asks Bluesky's public
 * typeahead from the browser (no viewer identity sent), then hands the
 * resulting DIDs (and the query) to this endpoint, which says which of them
 * the server already knows are on tvlog and adds the viewer's own tvlog
 * people who match, all from the local index. No outbound calls.
 *
 * Relative imports only (with .ts), for Node's strip-types
 * (scripts/search-scopes-check.ts).
 */
import { isPlausibleDid } from "./friends/feed.ts";

export const MEMBERS_KNOWN = {
  /** DIDs per request: one typeahead page. */
  maxDids: 10,
  /** Query characters looked at for local matches. */
  maxQuery: 64,
  /** The viewer's own tvlog people returned per query. */
  localLimit: 5,
  /** Per-session calls: a burst of this many, refilled at this per minute. */
  perMinute: 60,
};

export type KnownRequest = { dids: string[]; q: string | null };

/**
 * `{ dids: string[], q?: string }`: at most MEMBERS_KNOWN.maxDids DIDs, each
 * a plausible did:plc / did:web (duplicates folded), and an optional query
 * (trimmed, a leading @ dropped, capped). Anything else is refused whole.
 */
export function parseKnownRequest(body: unknown): { ok: true; value: KnownRequest } | { ok: false; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { ok: false, error: "Expected an object" };
  const { dids, q } = body as { dids?: unknown; q?: unknown };
  if (!Array.isArray(dids)) return { ok: false, error: "dids must be an array" };
  if (dids.length > MEMBERS_KNOWN.maxDids) return { ok: false, error: `At most ${MEMBERS_KNOWN.maxDids} dids` };
  if (!dids.every((d) => isPlausibleDid(d))) return { ok: false, error: "Invalid did" };
  if (q !== undefined && q !== null && typeof q !== "string") return { ok: false, error: "q must be a string" };
  return { ok: true, value: { dids: [...new Set(dids as string[])], q: localPrefix(q ?? null) } };
}

/**
 * The query as a lowercase LIKE prefix with `\`, `%` and `_` escaped, or
 * null when there is nothing to match (under 2 characters, or a DID / URL).
 */
export function localPrefix(raw: string | null): string | null {
  if (raw === null) return null;
  const q = [...raw.trim().replace(/^@+/, "").toLowerCase()].slice(0, MEMBERS_KNOWN.maxQuery).join("").trim();
  if (q.length < 2 || /^did:/.test(q) || q.includes("://")) return null;
  return q.replace(/[\\%_]/g, (c) => `\\${c}`);
}
