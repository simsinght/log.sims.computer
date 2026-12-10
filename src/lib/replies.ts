/**
 * Replies on notes (at.stim.tv.reply): the record, where it lives, who may
 * read what, the text rules and the bounds. Pure; relative imports only
 * (with .ts), so scripts/replies-check.ts and the appview store load it
 * under Node.
 *
 * The subject is the LOG whose note is replied to, as for likes
 * (src/lib/likes.ts): its at-uri in the author's public repo and its CID
 * when replied. The thread is flat: every reply attaches to the note, never
 * to another reply. The key is a TID (many replies per replier and note).
 *
 * Where a reply lives follows the note's audience when written:
 *  - a PUBLIC note: the replier's public repo (a public record, like any
 *    Bluesky reply);
 *  - a FRIENDS-ONLY note: the replier's own friends space (at.stim.tv.friends,
 *    members = the replier's tvlog mutuals, which include the author). Never
 *    public: a public reply would say that the note exists and who wrote it.
 * A private note takes no replies.
 *
 * Who reads a reply (THE rule, here only: replyVisible):
 *  - a PUBLIC reply: anyone who can see the note;
 *  - a FRIENDS reply: the replier; and anyone else who is a current tvlog
 *    mutual of the REPLIER (so they are a member of the replier's friends
 *    space and their own credential can read it) AND can see the note (its
 *    author, or a mutual of the author). The author is always a mutual of the
 *    replier when the reply was written; an unfollow since hides it at once.
 */
import { isPlausibleDid, isPlausibleRkey } from "./friends/feed.ts";
import { parseLogUri, type NoteAudience } from "./likes.ts";

export const REPLY_COLLECTION = "at.stim.tv.reply";

export type ReplyVisibility = "public" | "friends";

/** The lexicon's limit (graphemes), enforced before every write. */
export const MAX_REPLY_GRAPHEMES = 1000;
/** ...and in UTF-16 units / bytes, a backstop against odd input. */
export const MAX_REPLY_CHARS = 10_000;

export const REPLY_LIMITS = {
  /** Replies kept in the index per note (the oldest are kept; later ones are refused). */
  perNote: 200,
  /** Replies one account may send through tvlog per hour (all notes). */
  perReplierPerHour: 30,
  /** ...and per note per hour. */
  perNotePerHour: 5,
  /** Replies kept per replier seen only on the network feed (a flood is bounded). */
  networkPerReplier: 2_000,
  /** A notification burst: replies by the same person on the same note within this collapse into one row. */
  burstMs: 10 * 60_000,
  /** Repliers whose friends space one thread read fetches, at most. */
  friendsRepliersPerThread: 8,
  /** A thread read's time budget (what's ready is shown; the rest on the next open). */
  threadBudgetMs: 2_500,
  /** Friends-space reply text in memory (never SQLite), per (viewer, replier). */
  textTtlMs: 5 * 60_000,
};

/** A TID (13 base32-sortable characters), the only key a reply may have. */
const TID_RE = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

export function isReplyRkey(v: unknown): v is string {
  return typeof v === "string" && TID_RE.test(v);
}

function graphemeCount(s: string): number {
  try {
    return [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s)].length;
  } catch {
    return Array.from(s).length;
  }
}

/**
 * Reply text as written (the API) or read (anyone's record): control
 * characters other than line breaks and tabs dropped, CRLF to LF, at most
 * two blank lines in a row, trimmed. Plain text: nothing is parsed or linked.
 */
// Built from escapes (a literal U+2028 would end the line inside a regex literal).
const STRIP_RE = new RegExp("[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u202A-\\u202E\\u2066-\\u2069\\u2028\\u2029]", "g");

export function cleanReplyText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    // C0 (bar \t and \n), DEL, C1, bidi overrides/isolates, zero-width
    // line/paragraph separators: none belong in a reply.
    .replace(STRIP_RE, "")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

/** The API's text: cleaned, non-empty, within the limits. */
export function parseReplyText(raw: unknown): { ok: true; text: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || raw.length > MAX_REPLY_CHARS * 2) return { ok: false, error: "Write a reply first." };
  const text = cleanReplyText(raw);
  if (!text) return { ok: false, error: "Write a reply first." };
  if (text.length > MAX_REPLY_CHARS || graphemeCount(text) > MAX_REPLY_GRAPHEMES) {
    return { ok: false, error: `Replies are at most ${MAX_REPLY_GRAPHEMES} characters.` };
  }
  return { ok: true, text };
}

export function buildReplyRecord(
  subject: { uri: string; cid: string },
  text: string,
  now: Date = new Date(),
): Record<string, unknown> {
  return { $type: REPLY_COLLECTION, subject: { uri: subject.uri, cid: subject.cid }, text, createdAt: now.toISOString() };
}

export interface Reply {
  /** The note's author and their log's rkey. */
  author: string;
  rkey: string;
  text: string;
  createdMs: number;
}

const CID_RE = /^[a-z0-9]{8,120}$/i;

/**
 * A reply record (hostile input: the network feed carries anyone's, a
 * friends space anyone's mutual's) → the reply, or null: a TID key, the
 * subject an at.stim.tv.log at-uri with a plausible CID, text that is
 * non-empty and within the limits once cleaned. A missing or odd createdAt
 * dates it `seenMs` (never in the future of it).
 */
export function toReply(rkey: unknown, value: unknown, seenMs: number): Reply | null {
  if (!isReplyRkey(rkey)) return null;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const subject = v.subject;
  if (typeof subject !== "object" || subject === null || Array.isArray(subject)) return null;
  const { uri, cid } = subject as Record<string, unknown>;
  const parsed = parseLogUri(uri);
  if (!parsed || typeof cid !== "string" || !CID_RE.test(cid)) return null;
  const t = parseReplyText(v.text);
  if (!t.ok) return null;
  const createdAt = v.createdAt;
  const ms = typeof createdAt === "string" && createdAt.length <= 40 ? Date.parse(createdAt) : NaN;
  const createdMs = Number.isFinite(ms) && ms > 0 ? Math.min(ms, seenMs) : seenMs;
  return { ...parsed, text: t.text, createdMs };
}

/** Where a reply by this viewer on a note of this audience goes. */
export function replyHome(audience: NoteAudience): ReplyVisibility {
  return audience === "friends" ? "friends" : "public";
}

/** One indexed reply as the counts and threads see it (text only for a public one). */
export interface ReplyRow {
  replier: string;
  replyRkey: string;
  visibility: ReplyVisibility;
  createdMs: number;
  /** Public replies only; never set for a friends one (the index holds none). */
  text?: string | null;
}

/**
 * Whether `viewer`, who can see the note by `author`, may see this reply
 * (see the header). `isMutual(a, b)`: a current tvlog mutual follow.
 */
export function replyVisible(
  viewer: string,
  author: string,
  row: { replier: string; visibility: ReplyVisibility },
  isMutual: (a: string, b: string) => boolean,
): boolean {
  if (row.visibility === "public") return true;
  if (row.replier === viewer) return true;
  if (!isMutual(viewer, row.replier)) return false;
  return viewer === author || isMutual(viewer, author);
}

/** What a viewer is shown on one note row: the replies they may see (0 = none). */
export interface ReplyView {
  count: number;
}

export function replyView(
  viewer: string,
  author: string,
  rows: readonly ReplyRow[],
  isMutual: (a: string, b: string) => boolean,
): ReplyView {
  return { count: rows.filter((r) => replyVisible(viewer, author, r, isMutual)).length };
}

/**
 * The API's note: `{ author, rkey, audience }` (body or query): a plausible
 * DID (the caller's own is fine: authors reply on their notes), a plausible
 * rkey, and which note the viewer saw: "public" or "friends".
 */
export function parseReplySubject(raw: {
  author?: unknown;
  rkey?: unknown;
  audience?: unknown;
}): { ok: true; author: string; rkey: string; audience: NoteAudience } | { ok: false; error: string } {
  const author = typeof raw.author === "string" ? raw.author.trim() : "";
  const rkey = typeof raw.rkey === "string" ? raw.rkey.trim() : "";
  if (!isPlausibleDid(author) || !isPlausibleRkey(rkey)) return { ok: false, error: "A note is required" };
  const a = raw.audience;
  if (a !== "public" && a !== "friends") return { ok: false, error: "Invalid audience" };
  return { ok: true, author, rkey, audience: a };
}

/**
 * Per-replier write limits (REPLY_LIMITS: per hour overall, per note per
 * hour), in memory: sends are counted whether or not the reply is deleted
 * later, so delete-and-send-again doesn't get round them. `now` injected.
 */
export function createReplyLimiter(limits = REPLY_LIMITS) {
  const HOUR = 60 * 60_000;
  const sent = new Map<string, { at: number; note: string }[]>();
  function recent(replier: string, now: number) {
    const list = (sent.get(replier) ?? []).filter((s) => s.at > now - HOUR);
    if (list.length) sent.set(replier, list);
    else sent.delete(replier);
    return list;
  }
  return {
    /** null when allowed, else the message to answer with. */
    check(replier: string, note: string, now: number): string | null {
      const list = recent(replier, now);
      if (list.length >= limits.perReplierPerHour) return "You've sent a lot of replies. Try again in a while.";
      if (list.filter((s) => s.note === note).length >= limits.perNotePerHour) {
        return "That's a lot of replies on one note. Try again in a while.";
      }
      return null;
    },
    record(replier: string, note: string, now: number): void {
      const list = recent(replier, now);
      list.push({ at: now, note });
      sent.set(replier, list);
      if (sent.size > 5_000) {
        for (const k of sent.keys()) {
          recent(k, now);
          if (sent.size <= 4_000) break;
        }
      }
    },
  };
}
