/**
 * The search's Members scope, the pure parts. Members are tvlog's own users:
 * accounts that signed in here (`accounts`) or were seen with tvlog records
 * (`network_accounts.logs_seen`). They are searched SERVER-SIDE over a local
 * directory (`network_profiles`: handle, Bluesky name, avatar, tvlog name;
 * src/lib/appview/membersStore.ts memberSearch), never through Bluesky's search, so
 * an account that isn't on tvlog can't come up.
 *
 * GET /api/members/search?q=  (signed in, rate-limited per session)
 *   q absent          → the viewer's tvlog people (friends, following,
 *                       followers) as suggestions
 *   q 1–64 characters → matching members (after trimming and a leading @)
 *
 * Relative imports only (with .ts), for Node's strip-types
 * (scripts/search-scopes-check.ts).
 */
import { personName, searchFold } from "./displayName.ts";

export const MEMBERS = {
  /** Characters of the query (after trimming and a leading @). */
  maxQuery: 64,
  /** Rows per answer. */
  limit: 20,
  /** Per-session calls: a burst of this many, refilled at this per minute. */
  perMinute: 60,
};

export type MemberQuery =
  | { ok: true; value: { suggest: true } | { suggest: false; q: string } }
  | { ok: false; error: string };

/**
 * `?q=` → what to answer. Absent: suggestions. Otherwise trimmed, leading
 * @s dropped, and then 1 to MEMBERS.maxQuery characters (code points), or
 * refused. The value returned is folded (searchFold) and LIKE-escaped
 * (`\`, `%`, `_` with a `\`), ready for the store.
 */
export function parseMemberQuery(raw: string | null): MemberQuery {
  if (raw === null) return { ok: true, value: { suggest: true } };
  const v = raw.trim().replace(/^@+/, "").trim();
  const n = [...v].length;
  if (n < 1) return { ok: false, error: "q must be 1 to 64 characters" };
  if (n > MEMBERS.maxQuery) return { ok: false, error: "q must be 1 to 64 characters" };
  return { ok: true, value: { suggest: false, q: likeEscape(searchFold(v)) } };
}

/** `\`, `%` and `_` escaped for a LIKE … ESCAPE '\' pattern. */
export function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export type MemberRelation = "friends" | "following" | "follows-you" | null;

export function memberRelation(iFollow: boolean, followsYou: boolean): MemberRelation {
  return iFollow && followsYou ? "friends" : iFollow ? "following" : followsYou ? "follows-you" : null;
}

export const RELATION_LABEL: Record<Exclude<MemberRelation, null>, string> = {
  friends: "Friends",
  following: "Following",
  "follows-you": "Follows you",
};

/** One row of the answer: what the browser shows (public profile fields only). */
export interface MemberResult {
  did: string;
  handle: string;
  name: string;
  avatar: string | null;
  relation: MemberRelation;
}

// cdn.bsky.app serves a small variant of the same avatar blob.
function thumbnail(url: string | null): string | null {
  return url ? url.replace("/img/avatar/plain/", "/img/avatar_thumbnail/plain/") : null;
}

/** A store row → the answer's row: the name by tvlog name → Bluesky name → handle. */
export function toMemberResult(r: {
  did: string;
  handle: string;
  displayName: string | null;
  tvDisplayName: string | null;
  avatar: string | null;
  iFollow: boolean;
  followsYou: boolean;
}): MemberResult {
  return {
    did: r.did,
    handle: r.handle,
    name: personName(r) ?? r.handle,
    avatar: thumbnail(r.avatar),
    relation: memberRelation(r.iFollow, r.followsYou),
  };
}
