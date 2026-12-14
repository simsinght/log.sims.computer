/**
 * Likes on notes, wired up: liking and unliking (the record in the right
 * home, the index, the author's notification), the hearts laid over note
 * rows, and the author's "who liked" list. The decisions are in
 * src/lib/likes.ts (key, homes, who sees what); the PDS writes in
 * src/lib/atproto/likes.ts.
 *
 * Rules this file keeps:
 *  - Only a note the viewer can read can be liked: a PUBLIC note (the index
 *    says the author's public log has one, or one read of that log from
 *    their PDS through safeFetch), or a FRIENDS-only note by a current
 *    mutual that the viewer's own credential read. Never a private note,
 *    never one's own.
 *  - A friends-only note's like goes to the liker's friends space (created
 *    on the first one, members = their mutuals), never the public repo; a
 *    write this session can't make there is refused, never sent public.
 *  - The index learns of every like made here at once (write-through); a
 *    public like made elsewhere arrives on the network socket; a like made
 *    by another client in a friends space is not seen at all (spaces have no
 *    firehose).
 */
import type { Agent } from "@atproto/api";
import { getStore } from "@/lib/appview/service";
import { getSession } from "@/lib/session";
import { deleteLike, putLike, sessionCanLike } from "@/lib/atproto/likes";
import { isReauthError } from "@/lib/atproto/scopes";
import { getPublicRecord } from "@/lib/social/remote";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { ensureFriendsSpaceFor, friendNoteReadable } from "@/lib/friendsNotes/server";
import { profilesFor } from "@/lib/friends/server";
import { friendName } from "@/lib/friends/feed";
import { LOG_COLLECTION, likeHome, likeView, type LikeView, type LikeVisibility, type NoteAudience } from "@/lib/likes";
import { notifyLike, retractLike } from "@/lib/notifications/record";
import { count } from "@/lib/metrics/counters";
import { errName } from "@/lib/errors";
import { handleAsName } from "@/lib/displayName";

/** A refusal with its own answer (the route sends status, message and `reauth`). */
export class LikeError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reauth?: "like" | "friends",
  ) {
    super(message);
    this.name = "LikeError";
  }
}

export const LIKE_REAUTH_MESSAGE = "Sign in again to like notes.";
const UNAVAILABLE = "That note can't be liked right now.";

function store() {
  try {
    return getStore();
  } catch {
    return null;
  }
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

/** The public log's CID (a friends-only note's like still names the public log). */
async function logCid(author: string, rkey: string): Promise<string | null> {
  const indexed = store()?.publicLogCid(author, rkey) ?? null;
  if (indexed) return indexed;
  const rec = await getPublicRecord(author, LOG_COLLECTION, rkey).catch(() => null);
  return rec?.cid ?? null;
}

/**
 * The signed-in `viewer` likes the note on `author`'s log `rkey`, which
 * they saw as `audience`. Throws LikeError (not readable, no grant).
 */
export async function likeNote(
  agent: Agent,
  viewer: string,
  subject: { author: string; rkey: string; audience: NoteAudience },
): Promise<void> {
  const st = store();
  if (!st) throw new LikeError(UNAVAILABLE, 503);
  const home = likeHome(subject.audience);
  if (!(await sessionCanLike(agent, viewer, home))) {
    count("likes.refused");
    throw new LikeError(LIKE_REAUTH_MESSAGE, 403, home === "friends" ? "friends" : "like");
  }
  let cid: string | null;
  if (home === "friends") {
    const route = await friendsRouteFor(agent, await getSession());
    if (route?.access === "reauth") throw new LikeError(LIKE_REAUTH_MESSAGE, 403, "friends");
    if (route?.access !== "ok") throw new LikeError(UNAVAILABLE, 409);
    if (!(await friendNoteReadable(agent, viewer, subject.author, subject.rkey))) {
      count("likes.refused");
      throw new LikeError("That note isn't available.", 404);
    }
    cid = await logCid(subject.author, subject.rkey);
    if (cid) await ensureFriendsSpaceFor(agent, viewer);
  } else {
    cid = await publicNoteCid(subject.author, subject.rkey);
  }
  if (!cid) {
    count("likes.refused");
    throw new LikeError("That note isn't available.", 404);
  }
  const prior = st.likeOf(viewer, subject.author, subject.rkey);
  let made: { rkey: string; createdMs: number };
  try {
    made = await putLike(agent, viewer, home, { ...subject, cid });
  } catch (err) {
    if (isReauthError(err)) throw new LikeError(LIKE_REAUTH_MESSAGE, 403, home === "friends" ? "friends" : "like");
    throw err;
  }
  // The note changed audience since an earlier like: that one goes (best
  // effort), so a like never stays wider than the note is now.
  if (prior && prior !== home) {
    await deleteLike(agent, viewer, prior, subject).catch((err) =>
      console.warn("[likes] old like not removed", { error: errName(err) }),
    );
  }
  st.likeUpsert({
    liker: viewer,
    author: subject.author,
    rkey: subject.rkey,
    visibility: home,
    likeRkey: made.rkey,
    createdMs: made.createdMs,
    now: Date.now(),
  });
  count("likes.likes");
  // New to the index before this write: the author is told. (Not the
  // upsert's own answer: the liker's friends-space re-read, started when the
  // space was ensured, can index the record first. The dedupe key makes a
  // second call a no-op.)
  if (prior === null) notifyLike(st, viewer, subject.author, subject.rkey);
}

/** The signed-in `viewer` takes back their like of the note (from wherever it lives). */
export async function unlikeNote(agent: Agent, viewer: string, subject: { author: string; rkey: string }): Promise<void> {
  const st = store();
  if (!st) throw new LikeError(UNAVAILABLE, 503);
  const known = st.likeOf(viewer, subject.author, subject.rkey);
  // Unknown to the index: the public repo (where a like made elsewhere
  // would be); a friends-space like is always known (only made here).
  const home: LikeVisibility = known ?? "public";
  if (!(await sessionCanLike(agent, viewer, home))) {
    throw new LikeError(LIKE_REAUTH_MESSAGE, 403, home === "friends" ? "friends" : "like");
  }
  try {
    await deleteLike(agent, viewer, home, subject);
  } catch (err) {
    if (isReauthError(err)) throw new LikeError(LIKE_REAUTH_MESSAGE, 403, home === "friends" ? "friends" : "like");
    throw err;
  }
  st.likeDelete(viewer, subject.author, subject.rkey);
  count("likes.unlikes");
  retractLike(st, viewer, subject.author, subject.rkey);
}

/** The note's author removed it (an empty note): its likes and their notifications go from the index. */
export function forgetNoteLikes(author: string, rkey: string): void {
  try {
    store()?.likesDeleteSubject(author, rkey);
  } catch {
    // the next delete of the log cleans up anyway
  }
}

/**
 * Hearts for note rows: `author/rkey` → what `viewer` sees (likes.ts
 * likeView). Empty without the index. Never throws.
 */
export function likeViewsFor(
  viewer: string,
  notes: readonly { author: string; rkey: string; audience: NoteAudience }[],
): Map<string, LikeView> {
  const out = new Map<string, LikeView>();
  try {
    const st = store();
    if (!st || notes.length === 0) return out;
    const rows = st.likesFor(notes);
    for (const n of notes) {
      out.set(`${n.author}/${n.rkey}`, likeView(viewer, n.author, n.audience, rows.get(`${n.author}/${n.rkey}`) ?? []));
    }
  } catch {
    // no hearts this time
  }
  return out;
}

export interface Liker {
  did: string;
  name: string;
  handle: string | null;
  avatar: string | null;
}

/** Who liked the viewer's own note `rkey`, newest first (the author only: it is their note). */
export async function likersOf(viewer: string, rkey: string): Promise<Liker[]> {
  const st = store();
  if (!st) return [];
  const rows = st.likesFor([{ author: viewer, rkey }]).get(`${viewer}/${rkey}`) ?? [];
  const dids = rows.map((r) => r.liker).slice(0, 200);
  const profiles = await profilesFor(dids, 1_200).catch(() => new Map());
  const out: Liker[] = [];
  for (const did of dids) {
    const p = profiles.get(did) ?? null;
    const handle = p?.handle ?? st.getAccount(did)?.handle ?? null;
    out.push({ did, name: friendName(p) ?? handleAsName(handle) ?? "Someone", handle, avatar: p?.avatar ?? null });
  }
  return out;
}
