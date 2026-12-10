/**
 * Replies on notes, wired up: writing and deleting a reply (the record in
 * the right home, the index, the author's notification), the counts laid
 * over note rows, and a note's thread as one viewer may read it. The
 * decisions are in src/lib/replies.ts (homes, who reads what, text rules,
 * limits); the PDS writes in src/lib/atproto/replies.ts.
 *
 * Rules this file keeps:
 *  - Only a note the viewer can read takes a reply or shows a thread: a
 *    PUBLIC note (the index says the author's public log has one, or one
 *    read of that log through safeFetch), or a FRIENDS-only note that is the
 *    viewer's own or by a current mutual whose note the viewer's own
 *    credential read. Never a private note.
 *  - A friends-only note's reply goes to the replier's friends space
 *    (created on the first one), never the public repo; a write this session
 *    can't make there is refused, never sent public.
 *  - The index stores a public reply's text (a public record) and never a
 *    friends reply's: that is read live with the VIEWER's own credential
 *    (friendsNotes readFriendsSpaceAs: guarded transport, the server-wide
 *    fetch gate), held in memory minutes, a few repliers per thread read and
 *    within a time budget. What isn't ready is left for the next open.
 *  - Logs and metrics carry counts and error names only.
 */
import type { Agent } from "@atproto/api";
import { getStore } from "@/lib/appview/service";
import { getSession } from "@/lib/session";
import { createReply, deleteReply as deleteReplyRecord, replyDest, sessionCanReply } from "@/lib/atproto/replies";
import { listRecords } from "@/lib/atproto/write";
import { isReauthError } from "@/lib/atproto/scopes";
import { getPublicRecord } from "@/lib/social/remote";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { ensureFriendsSpaceFor, friendNoteReadable, readFriendsSpaceAs } from "@/lib/friendsNotes/server";
import { profilesFor } from "@/lib/friends/server";
import { friendName } from "@/lib/friends/feed";
import { LOG_COLLECTION, type NoteAudience } from "@/lib/likes";
import {
  REPLY_COLLECTION,
  REPLY_LIMITS,
  createReplyLimiter,
  replyHome,
  replyView,
  replyVisible,
  toReply,
  type ReplyRow,
  type ReplyView,
  type ReplyVisibility,
} from "@/lib/replies";
import { notifyReply, retractReply } from "@/lib/notifications/record";
import { count, addMsSince } from "@/lib/metrics/counters";
import { singleton } from "@/lib/singleton";
import { ttlCache } from "@/lib/ttlCache";
import { errName } from "@/lib/errors";

/** A refusal with its own answer (the route sends status, message and `reauth`). */
export class ReplyError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reauth?: "reply" | "friends",
  ) {
    super(message);
    this.name = "ReplyError";
  }
}

export const REPLY_REAUTH_MESSAGE = "Sign in again to reply.";
const UNAVAILABLE = "Replies aren't available right now.";
const NOT_FOUND = "That note isn't available.";
const NEGATIVE_TTL_MS = 2 * 60_000;

const S = singleton("__tvlogReplies", () => ({
  limiter: createReplyLimiter(),
  // `${viewer} ${replier}` → that replier's friends-space reply texts as the
  // viewer may read them (rkey → text). Memory only, minutes.
  texts: ttlCache<string, Map<string, string>>({ ttlMs: REPLY_LIMITS.textTtlMs, max: 2_000 }),
}));

function store() {
  try {
    return getStore();
  } catch {
    return null;
  }
}

/** Whether `viewer` follows `b` on tvlog and `b` follows back (the index). */
function mutualFn(st: NonNullable<ReturnType<typeof store>>) {
  return (a: string, b: string) => a !== b && st.tvMutual(a, b);
}

/** The public note's log CID, after checking it IS a public note: the index, else one read of the log. */
async function publicNoteCid(author: string, rkey: string): Promise<string | null> {
  const st = store();
  const indexed = st?.publicLogCid(author, rkey) ?? null;
  if (indexed && st?.hasPublicNote(author, rkey)) return indexed;
  const rec = await getPublicRecord(author, LOG_COLLECTION, rkey).catch(() => null);
  if (!rec?.cid) return null;
  const note = rec.value.note;
  return typeof note === "string" && note.trim() ? rec.cid : null;
}

/** The public log's CID (a friends-only note's reply still names the public log). */
async function logCid(author: string, rkey: string): Promise<string | null> {
  const indexed = store()?.publicLogCid(author, rkey) ?? null;
  if (indexed) return indexed;
  const rec = await getPublicRecord(author, LOG_COLLECTION, rkey).catch(() => null);
  return rec?.cid ?? null;
}

/**
 * The note's log CID when `viewer` can read the note as `audience` (see the
 * header), else null. A friends-only note needs the viewer's friends access
 * (throws ReplyError for "sign in again" when `forWrite`).
 */
async function readableNote(
  agent: Agent,
  viewer: string,
  note: { author: string; rkey: string; audience: NoteAudience },
): Promise<string | null> {
  const st = store();
  if (!st) throw new ReplyError(UNAVAILABLE, 503);
  if (note.audience === "public") return publicNoteCid(note.author, note.rkey);
  if (note.author === viewer) return st.hasFriendsNote(viewer, note.rkey) ? logCid(viewer, note.rkey) : null;
  if (!(await friendNoteReadable(agent, viewer, note.author, note.rkey))) return null;
  return logCid(note.author, note.rkey);
}

/** One reply as a thread shows it. */
export interface ReplyItem {
  replier: string;
  /** The reply record's key. */
  rkey: string;
  name: string;
  handle: string | null;
  avatar: string | null;
  text: string;
  createdMs: number;
  /** The viewer wrote it (may delete it). */
  own: boolean;
  /** It sits in the replier's friends space. */
  friends: boolean;
}

async function peopleFor(st: NonNullable<ReturnType<typeof store>>, dids: string[]) {
  const profiles = await profilesFor(dids, 800).catch(() => new Map());
  return (did: string) => {
    const p = profiles.get(did) ?? null;
    const handle = p?.handle ?? (st.getAccount(did)?.handle || null);
    return { name: friendName(p) ?? handle ?? "Someone", handle: handle && handle !== did ? handle : null, avatar: p?.avatar ?? null };
  };
}

/**
 * The signed-in `viewer` replies `text` (already cleaned: replies.ts
 * parseReplyText) on the note on `author`'s log `rkey`, seen as
 * `audience`. Throws ReplyError (limits, not readable, no grant).
 */
export async function postReply(
  agent: Agent,
  viewer: string,
  note: { author: string; rkey: string; audience: NoteAudience },
  text: string,
): Promise<ReplyItem> {
  const st = store();
  if (!st) throw new ReplyError(UNAVAILABLE, 503);
  const noteKey = `${note.author}/${note.rkey}`;
  const limited = S.limiter.check(viewer, noteKey, Date.now());
  if (limited) {
    count("replies.rateLimited");
    throw new ReplyError(limited, 429);
  }
  const home = replyHome(note.audience);
  const reauth = home === "friends" ? "friends" : "reply";
  if (!(await sessionCanReply(agent, viewer, home))) {
    count("replies.refused");
    throw new ReplyError(REPLY_REAUTH_MESSAGE, 403, reauth);
  }
  if (home === "friends") {
    const route = await friendsRouteFor(agent, await getSession());
    if (route?.access === "reauth") throw new ReplyError(REPLY_REAUTH_MESSAGE, 403, "friends");
    if (route?.access !== "ok") throw new ReplyError(UNAVAILABLE, 409);
  }
  const cid = await readableNote(agent, viewer, note);
  if (!cid) {
    count("replies.refused");
    throw new ReplyError(NOT_FOUND, 404);
  }
  if (home === "friends") await ensureFriendsSpaceFor(agent, viewer);
  let made: { rkey: string; createdMs: number };
  try {
    made = await createReply(agent, viewer, home, { author: note.author, rkey: note.rkey, cid }, text);
  } catch (err) {
    if (isReauthError(err)) throw new ReplyError(REPLY_REAUTH_MESSAGE, 403, reauth);
    throw err;
  }
  S.limiter.record(viewer, noteKey, made.createdMs);
  st.replyUpsert({
    replier: viewer,
    visibility: home,
    replyRkey: made.rkey,
    author: note.author,
    rkey: note.rkey,
    text: home === "public" ? text : null,
    createdMs: made.createdMs,
    now: Date.now(),
  });
  if (home === "friends") {
    // The replier's own text, for their next thread read (memory only).
    const own = S.texts.get(`${viewer} ${viewer}`);
    if (own) own.set(made.rkey, text);
  }
  count("replies.replies");
  notifyReply(st, viewer, note.author, note.rkey, made.rkey);
  const who = (await peopleFor(st, [viewer]))(viewer);
  return { replier: viewer, rkey: made.rkey, ...who, text, createdMs: made.createdMs, own: true, friends: home === "friends" };
}

/**
 * The signed-in `viewer` deletes their reply `replyRkey` from wherever it
 * lives: the index says where; a reply it doesn't know (made elsewhere, or
 * left behind when its note was deleted) is deleted from the public repo and,
 * when this session can, from the viewer's own friends space too (a delete
 * of a missing record is a no-op).
 */
export async function removeReply(agent: Agent, viewer: string, replyRkey: string): Promise<void> {
  const st = store();
  if (!st) throw new ReplyError(UNAVAILABLE, 503);
  const known = st.replyOf(viewer, replyRkey);
  const homes: ReplyVisibility[] = known ? [known.visibility] : ["public", "friends"];
  for (const home of homes) {
    const reauth = home === "friends" ? "friends" : "reply";
    const may = await sessionCanReply(agent, viewer, home);
    if (!may) {
      if (known || home === "public") throw new ReplyError(REPLY_REAUTH_MESSAGE, 403, reauth);
      continue;
    }
    try {
      await deleteReplyRecord(agent, viewer, home, replyRkey);
    } catch (err) {
      if (isReauthError(err)) throw new ReplyError(REPLY_REAUTH_MESSAGE, 403, reauth);
      // An unknown reply's friends-space try: no space, or nothing there.
      if (known || home === "public") throw err;
    }
  }
  const gone = known ? st.replyDelete(viewer, known.visibility, replyRkey) : null;
  S.texts.get(`${viewer} ${viewer}`)?.delete(replyRkey);
  count("replies.deletes");
  if (gone) retractReply(st, viewer, gone.author, gone.rkey);
}

/** The note's author removed it (an empty note): its replies and their notifications go from the index. */
export function forgetNoteReplies(author: string, rkey: string): void {
  try {
    store()?.repliesDeleteSubject(author, rkey);
  } catch {
    // the next delete of the log cleans up anyway
  }
}

/**
 * Reply counts for note rows: `author/rkey` → what `viewer` sees
 * (replies.ts replyView). Empty without the index. Never throws.
 */
export function replyViewsFor(viewer: string, notes: readonly { author: string; rkey: string }[]): Map<string, ReplyView> {
  const out = new Map<string, ReplyView>();
  try {
    const st = store();
    if (!st || notes.length === 0) return out;
    const rows = st.repliesFor(notes);
    const isMutual = mutualFn(st);
    for (const n of notes) {
      const key = `${n.author}/${n.rkey}`;
      out.set(key, replyView(viewer, n.author, rows.get(key) ?? [], isMutual));
    }
  } catch {
    // no counts this time
  }
  return out;
}

/** `replier`'s friends-space reply texts as `viewer` may read them (cached; a failure caches "none" briefly). */
async function friendsTexts(agent: Agent, viewer: string, replier: string): Promise<Map<string, string>> {
  const key = `${viewer} ${replier}`;
  const hit = S.texts.get(key);
  if (hit) return hit;
  const started = Date.now();
  const out = new Map<string, string>();
  try {
    const now = Date.now();
    const records =
      replier === viewer
        ? await ownFriendsReplies(agent, viewer)
        : await readFriendsSpaceAs(agent, viewer, replier, REPLY_COLLECTION, 3);
    for (const r of records) {
      const reply = toReply(r.rkey, r.value, now);
      if (reply) out.set(r.rkey, reply.text);
    }
    count("replies.friendsFetches");
    return S.texts.set(key, out);
  } catch (err) {
    count("replies.friendsFetchFailures");
    console.warn("[replies] friends replies unreadable", { error: errName(err) });
    return S.texts.set(key, out, NEGATIVE_TTL_MS);
  } finally {
    addMsSince("replies.friendsFetchMs", started);
  }
}

/** The viewer's own friends-space replies (their own session; no credential dance). */
async function ownFriendsReplies(agent: Agent, did: string): Promise<{ rkey: string; value: Record<string, unknown> }[]> {
  const out: { rkey: string; value: Record<string, unknown> }[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 3; page++) {
    const res = await listRecords(agent, replyDest(did, "friends"), { repo: did, collection: REPLY_COLLECTION, limit: 100, cursor });
    for (const r of res.records) out.push({ rkey: r.uri.split("/").pop() ?? "", value: r.value });
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) break;
  }
  return out;
}

function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p.catch(() => fallback), new Promise<T>((r) => (t = setTimeout(() => r(fallback), ms)))]).finally(() =>
    clearTimeout(t),
  );
}

/**
 * The note's thread as `viewer` may read it, oldest first. Public replies
 * from the index; friends ones fetched with the viewer's credential (at
 * most REPLY_LIMITS.friendsRepliersPerThread repliers, within the budget).
 * `partial`: some the viewer may see weren't ready (the client asks again).
 * Throws ReplyError 404 when the viewer can't read the note.
 */
export async function threadFor(
  agent: Agent,
  viewer: string,
  note: { author: string; rkey: string; audience: NoteAudience },
): Promise<{ replies: ReplyItem[]; partial: boolean }> {
  const st = store();
  if (!st) throw new ReplyError(UNAVAILABLE, 503);
  const started = Date.now();
  if (!(await readableNote(agent, viewer, note))) throw new ReplyError(NOT_FOUND, 404);
  count("replies.threads");
  const isMutual = mutualFn(st);
  const rows = st.repliesThread(note.author, note.rkey).filter((r) => replyVisible(viewer, note.author, r, isMutual));
  const friendsRows = rows.filter((r) => r.visibility === "friends");
  const repliers = [...new Set(friendsRows.map((r) => r.replier))];
  let fetchable: string[] = [];
  if (repliers.length) {
    // Reading others' spaces needs the viewer's friends access; their own replies don't.
    const route = repliers.some((d) => d !== viewer) ? await friendsRouteFor(agent, await getSession()) : null;
    fetchable = repliers.filter((d) => d === viewer || route?.access === "ok").slice(0, REPLY_LIMITS.friendsRepliersPerThread);
  }
  const peopleP = peopleFor(st, [...new Set(rows.map((r) => r.replier))]);
  const budget = Math.max(300, REPLY_LIMITS.threadBudgetMs - (Date.now() - started));
  const texts = new Map<string, Map<string, string>>();
  await within(
    Promise.all(fetchable.map(async (d) => texts.set(d, await friendsTexts(agent, viewer, d)))).then(() => undefined),
    budget,
    undefined,
  );
  const person = await peopleP;
  const replies: ReplyItem[] = [];
  let missing = 0;
  for (const r of rows) {
    const text = r.visibility === "public" ? r.text : texts.get(r.replier)?.get(r.replyRkey);
    if (!text) {
      missing++;
      continue;
    }
    replies.push({
      replier: r.replier,
      rkey: r.replyRkey,
      ...person(r.replier),
      text,
      createdMs: r.createdMs,
      own: r.replier === viewer,
      friends: r.visibility === "friends",
    });
  }
  // Rows whose text was fetched and isn't there (deleted elsewhere, or not
  // readable after all) don't make the answer partial; only unfinished ones do.
  const unfinished = friendsRows.filter((r) => !texts.has(r.replier) && fetchable.includes(r.replier)).length;
  if (missing) count("replies.missing", missing);
  addMsSince("replies.threadMs", started);
  return { replies, partial: unfinished > 0 };
}

export type { ReplyRow };
