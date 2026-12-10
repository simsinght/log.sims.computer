/**
 * Follows on tvlog (at.stim.tv.follow): the record, its key, and the pure
 * questions asked of follows. One record per followed account, in the
 * follower's PUBLIC repo, keyed by the subject's DID, so following is a
 * putRecord at that key (idempotent), unfollowing a deleteRecord, and "do I
 * follow X" one getRecord. No search, no duplicates.
 *
 * The key: the subject's DID with every "%" turned into "~". A DID's
 * characters are [A-Za-z0-9._:%-]; a record key's are [A-Za-z0-9._:~-], so
 * "%" (it only appears in a percent-encoded did:web port or path) is the one
 * character that doesn't carry over. "~" never appears in a DID, so the
 * mapping is one-to-one and reversible: did:plc:abc… is its own key,
 * did:web:example.com%3A8443 is did:web:example.com~3A8443. Readers ignore a
 * record whose key doesn't match its subject (it could never be found or
 * removed by key).
 *
 * Erasable TS, relative imports only (with .ts), so scripts/follow-check.ts
 * and the appview's derive.ts load it under Node's strip-types.
 */
import { isPlausibleDid } from "./friends/feed.ts";

export const FOLLOW_COLLECTION = "at.stim.tv.follow";

// The record-key grammar (atproto: 1-512 of [A-Za-z0-9._:~-], not "." / "..").
const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;

/** The record key for following `did` (see the header). Throws for a DID we wouldn't key rows by. */
export function followRkey(did: string): string {
  if (!isPlausibleDid(did)) throw new Error("not a DID");
  return did.replaceAll("%", "~");
}

/** The DID a follow record key names, or null when it isn't one. */
export function didFromFollowRkey(rkey: string): string | null {
  if (typeof rkey !== "string" || !RKEY_RE.test(rkey) || rkey.includes("%")) return null;
  const did = rkey.replaceAll("~", "%");
  return isPlausibleDid(did) ? did : null;
}

export function buildFollowRecord(subject: string, now: Date = new Date()): Record<string, unknown> {
  return { $type: FOLLOW_COLLECTION, subject, createdAt: now.toISOString() };
}

export interface Follow {
  rkey: string;
  /** The followed account's DID. */
  subject: string;
  createdAt: string;
  createdMs: number;
}

/**
 * A follow record → the follow, or null when it isn't a usable one: no
 * plausible `subject`, a key that isn't that subject's, or no parseable
 * `createdAt` (then the follow still counts, dated 0, so a hand-written
 * record without one isn't lost; only the subject and key are required to
 * match).
 */
export function toFollow(rkey: string, value: unknown): Follow | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const subject = v.subject;
  if (!isPlausibleDid(subject)) return null;
  if (didFromFollowRkey(rkey) !== subject) return null;
  const createdAt = typeof v.createdAt === "string" && v.createdAt.length <= 40 ? v.createdAt : "";
  const t = createdAt ? Date.parse(createdAt) : NaN;
  return { rkey, subject, createdAt, createdMs: Number.isFinite(t) ? t : 0 };
}

/** How the viewer and someone else stand: the profile's button and its quiet line. */
export type Relation = "none" | "following" | "followsYou" | "friends";

/** Mutual follows are "friends" (the button reads Friends); one way is following / follows you. */
export function relation(iFollow: boolean, followsMe: boolean): Relation {
  if (iFollow && followsMe) return "friends";
  if (iFollow) return "following";
  if (followsMe) return "followsYou";
  return "none";
}

/** The accounts in both lists (`following` ∩ `followers`), in `following`'s order. */
export function mutuals(following: readonly string[], followers: readonly string[]): string[] {
  const back = new Set(followers);
  return following.filter((d) => back.has(d));
}

/** Validates the API's `did` (body or query): a plausible DID that isn't the caller's own. */
export function parseFollowSubject(
  raw: unknown,
  self: string,
): { ok: true; did: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || !isPlausibleDid(raw.trim())) return { ok: false, error: "A valid DID is required" };
  const did = raw.trim();
  if (did === self) return { ok: false, error: "You can't follow yourself" };
  return { ok: true, did };
}

/** Follow all (the home's question) follows at most this many per tap. */
export const FOLLOW_ALL_MAX = 100;

/**
 * Who Follow all would follow: `candidates` (the viewer's Bluesky follows
 * who are tvlog members), minus those already followed and the viewer,
 * de-duplicated, at most `max`; `capped` when more were left.
 */
export function followAllTargets(
  candidates: readonly string[],
  following: ReadonlySet<string>,
  viewer: string,
  max: number = FOLLOW_ALL_MAX,
): { dids: string[]; capped: boolean } {
  const todo = [...new Set(candidates)].filter((d) => d !== viewer && !following.has(d));
  return { dids: todo.slice(0, max), capped: todo.length > max };
}
