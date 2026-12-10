/**
 * Likes on notes (at.stim.tv.like): the record, its key, where it lives, and
 * who may see what. Pure; relative imports only (with .ts), so
 * scripts/likes-check.ts and the appview store load it under Node.
 *
 * The subject is the LOG whose note is liked (a log has at most one note,
 * in one home at a time: inline in the public log, or an at.stim.tv.note at
 * the log's rkey in the author's friends space), as a strong ref: the log's
 * at-uri in the author's public repo and its CID when liked. Friends-only
 * notes exist only beside a public log (a whole diary in a space has none),
 * so every likeable note has one.
 *
 * Where the like lives follows the note's audience when liked:
 *  - a public note: the liker's PUBLIC repo (anyone may see it, like any
 *    Bluesky like);
 *  - a friends-only note: the liker's own FRIENDS space (at.stim.tv.friends,
 *    members = the liker's tvlog mutuals, which include the author). Never
 *    public: a public like would say that the note exists, who wrote it and
 *    that the liker read it.
 *
 * The key: the first 128 bits of SHA-256 of the subject's at-uri, base32
 * lower-case (26 characters, all in the record-key grammar). One like per
 * subject and liker whatever is tapped, liking is a put, unliking a delete,
 * and "did I like it" one lookup. A record whose key isn't its subject's is
 * ignored (it could never be found or removed by key).
 */
import { createHash } from "node:crypto";
import { isPlausibleDid, isPlausibleRkey } from "./friends/feed.ts";

export const LIKE_COLLECTION = "at.stim.tv.like";
export const LOG_COLLECTION = "at.stim.tv.log";

export type LikeVisibility = "public" | "friends";

/** A note's audience as a viewer meets it: what decides where a like goes and what counts are shown. */
export type NoteAudience = "public" | "friends";

/** The liked log's at-uri. */
export function logUri(author: string, rkey: string): string {
  return `at://${author}/${LOG_COLLECTION}/${rkey}`;
}

/** `at://<did>/at.stim.tv.log/<rkey>` → its parts, or null for anything else. */
export function parseLogUri(uri: unknown): { author: string; rkey: string } | null {
  if (typeof uri !== "string" || uri.length > 900 || !uri.startsWith("at://")) return null;
  const parts = uri.slice(5).split("/");
  if (parts.length !== 3) return null;
  const [author, collection, rkey] = parts;
  if (collection !== LOG_COLLECTION || !isPlausibleDid(author) || !isPlausibleRkey(rkey)) return null;
  return { author, rkey };
}

const B32 = "abcdefghijklmnopqrstuvwxyz234567";

/** The like's record key for a subject at-uri (see the header). */
export function likeRkey(subjectUri: string): string {
  const bytes = createHash("sha256").update(subjectUri, "utf8").digest().subarray(0, 16);
  let out = "";
  let buf = 0;
  let bits = 0;
  for (const b of bytes) {
    buf = (buf << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(buf >> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(buf << (5 - bits)) & 31];
  return out;
}

/** The like's key for the note on `author`'s log `rkey`. */
export function likeRkeyFor(author: string, rkey: string): string {
  return likeRkey(logUri(author, rkey));
}

const CID_RE = /^[a-z0-9]{8,120}$/i;

export function buildLikeRecord(subject: { uri: string; cid: string }, now: Date = new Date()): Record<string, unknown> {
  return { $type: LIKE_COLLECTION, subject: { uri: subject.uri, cid: subject.cid }, createdAt: now.toISOString() };
}

export interface Like {
  /** The liked note's author and their log's rkey. */
  author: string;
  rkey: string;
  createdMs: number;
}

/**
 * A like record (as hostile input: the network feed carries anyone's) →
 * the like, or null: the subject must be an at.stim.tv.log at-uri with a
 * plausible CID, and the record's key must be the subject's. A missing or
 * odd createdAt dates it `seenMs` (never in the future of it).
 */
export function toLike(rkey: unknown, value: unknown, seenMs: number): Like | null {
  if (typeof rkey !== "string" || rkey.length !== 26) return null;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const subject = (value as Record<string, unknown>).subject;
  if (typeof subject !== "object" || subject === null || Array.isArray(subject)) return null;
  const { uri, cid } = subject as Record<string, unknown>;
  const parsed = parseLogUri(uri);
  if (!parsed || typeof cid !== "string" || !CID_RE.test(cid)) return null;
  if (likeRkey(uri as string) !== rkey) return null;
  const createdAt = (value as Record<string, unknown>).createdAt;
  const t = typeof createdAt === "string" && createdAt.length <= 40 ? Date.parse(createdAt) : NaN;
  const createdMs = Number.isFinite(t) && t > 0 ? Math.min(t, seenMs) : seenMs;
  return { ...parsed, createdMs };
}

/** One indexed like, as the counts see it. */
export interface LikeRow {
  liker: string;
  visibility: LikeVisibility;
  createdMs: number;
}

/** What a viewer is shown on one note row. */
export interface LikeView {
  /** The viewer has liked it (any home). */
  liked: boolean;
  /** The count to show (0 = none), or null when this viewer isn't told. */
  count: number | null;
  /** The viewer may open who liked it (the author only). */
  canList: boolean;
  /** The viewer may tap the heart (not their own note). */
  canLike: boolean;
}

/**
 * Who sees what (THE rule, here only):
 *  - the author: every like, public and friends-only, and who;
 *  - anyone else on a PUBLIC note: the number of public likes (public
 *    records anyone could count), not who (the list is the author's);
 *  - anyone else on a FRIENDS-ONLY note: only their own heart. A like
 *    there sits in the liker's friends space, readable by the liker's
 *    mutuals; another friend of the author isn't necessarily one of them,
 *    so telling friend A that friend B liked it could reveal B's like (and
 *    B's reading) to someone B never shared it with.
 * The viewer's own heart is always theirs to see.
 */
export function likeView(viewer: string, author: string, audience: NoteAudience, rows: readonly LikeRow[]): LikeView {
  const liked = rows.some((r) => r.liker === viewer);
  if (viewer === author) {
    return { liked: false, count: rows.length, canList: rows.length > 0, canLike: false };
  }
  if (audience === "public") {
    return { liked, count: rows.filter((r) => r.visibility === "public").length, canList: false, canLike: true };
  }
  return { liked, count: null, canList: false, canLike: true };
}

/** Where a like by this viewer on a note of this audience goes. */
export function likeHome(audience: NoteAudience): LikeVisibility {
  return audience === "friends" ? "friends" : "public";
}

/**
 * The API's subject: `{ author, rkey, audience? }` (body or query). A
 * plausible DID that isn't the caller's, a plausible rkey, and (for a
 * like) which note the viewer saw: "public" or "friends".
 */
export function parseLikeSubject(
  raw: { author?: unknown; rkey?: unknown; audience?: unknown },
  self: string,
  needAudience: boolean,
): { ok: true; author: string; rkey: string; audience: NoteAudience | null } | { ok: false; error: string } {
  const author = typeof raw.author === "string" ? raw.author.trim() : "";
  const rkey = typeof raw.rkey === "string" ? raw.rkey.trim() : "";
  if (!isPlausibleDid(author) || !isPlausibleRkey(rkey)) return { ok: false, error: "A note is required" };
  if (author === self) return { ok: false, error: "That's your own note" };
  const a = raw.audience;
  if (a !== undefined && a !== "public" && a !== "friends") return { ok: false, error: "Invalid audience" };
  if (needAudience && a === undefined) return { ok: false, error: "Invalid audience" };
  return { ok: true, author, rkey, audience: (a as NoteAudience | undefined) ?? null };
}

/** At most this many likes are kept per liker seen only on the network feed (a flood is bounded). */
export const NETWORK_LIKES_PER_LIKER = 5_000;
