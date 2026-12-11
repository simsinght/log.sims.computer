/**
 * /note/<author>/<rkey>: one note and its replies, as the signed-in viewer
 * may read it. The page answers not-found for anything else, so it never
 * says whether a note the viewer can't read exists.
 *
 * Which note (src/lib/notePageCore.ts resolveNote; the same rules as
 * replying, src/lib/repliesServer.ts):
 *  - a FRIENDS-ONLY note: the viewer's own (their friends space, read with
 *    their own session), or a current tvlog mutual's that the viewer's own
 *    credential just read (friendsNotes friendNoteText);
 *  - else a PUBLIC note: the author's public log with a note (the index's
 *    copy, or one read of the log from their PDS);
 *  - never a private note, and never a note whose public log is gone.
 * The text is held only for the render (friends text: in memory, minutes,
 * as the notes sections do); nothing here is logged.
 */
import type { Agent } from "@atproto/api";
import { getStore } from "@/lib/appview/service";
import { resolveNote } from "@/lib/notePageCore";
import { getPublicRecord } from "@/lib/social/remote";
import { friendNoteText, ownFriendsNoteTexts } from "@/lib/friendsNotes/server";
import { profilesFor } from "@/lib/friends/server";
import { friendName, isPlausibleDid, isPlausibleRkey } from "@/lib/friends/feed";
import { LOG_COLLECTION, type LikeView, type NoteAudience } from "@/lib/likes";
import { likeViewsFor } from "@/lib/likesServer";
import { ReplyError, threadFor, type ReplyItem } from "@/lib/repliesServer";
import { getShowDetailShared } from "@/lib/tmdb";
import { count } from "@/lib/metrics/counters";

export interface NotePageData {
  author: { did: string; name: string; handle: string | null; avatar: string | null };
  rkey: string;
  audience: NoteAudience;
  text: string;
  /** What it is on: the show (title when TMDB answered) and the episode, when the log names one. */
  tmdbId: number;
  title: string | null;
  season: number | null;
  episode: number | null;
  /** When the log was made (the note's date). */
  createdMs: number | null;
  like: LikeView | null;
  replies: ReplyItem[];
  /** Some friends' replies weren't read in time (the page asks again). */
  partial: boolean;
}

function store() {
  try {
    return getStore();
  } catch {
    return null;
  }
}

/** The author's PUBLIC log (the index's copy when it holds one, else their PDS), or null. */
async function publicLog(author: string, rkey: string): Promise<Record<string, unknown> | null> {
  const st = store();
  if (st?.publicLogCid(author, rkey)) {
    const v = st.recordValue(author, LOG_COLLECTION, rkey)?.value;
    if (v) return v;
  }
  const rec = await getPublicRecord(author, LOG_COLLECTION, rkey).catch(() => null);
  return rec?.value ?? null;
}

/** The note as `viewer` may read it, or null (not found, not readable, private, malformed). */
export async function notePageFor(agent: Agent, viewer: string, author: string, rkey: string): Promise<NotePageData | null> {
  const st = store();
  if (!st) return null;
  count("replies.notePages");
  const resolved = await resolveNote(viewer, author, rkey, {
    hasFriendsNote: isPlausibleDid(author) && isPlausibleRkey(rkey) && st.hasFriendsNote(author, rkey),
    ownFriendsText: async () => (await ownFriendsNoteTexts(agent, viewer, [rkey])).get(rkey) ?? null,
    friendsText: () => friendNoteText(agent, viewer, author, rkey),
    publicLog: () => publicLog(author, rkey),
  });
  if (!resolved) {
    count("replies.notePagesNotFound");
    return null;
  }
  const { audience, text, tmdbId, watch } = resolved;
  const note = { author, rkey, audience };
  const [profiles, show, thread] = await Promise.all([
    profilesFor([author], 800).catch(() => new Map()),
    getShowDetailShared(tmdbId).catch(() => null),
    threadFor(agent, viewer, note).catch((err) => {
      if (err instanceof ReplyError && err.status === 404) return null;
      return { replies: [] as ReplyItem[], partial: true };
    }),
  ]);
  // The note was readable a moment ago and the thread says it isn't now (an unfollow in between).
  if (!thread) return null;
  const p = profiles.get(author) ?? null;
  const indexed = st.getAccount(author)?.handle;
  const handle = p?.handle ?? (indexed && indexed !== author ? indexed : null);
  const season = watch.season;
  const episode = watch.episode;
  const created = watch.createdAt ? Date.parse(watch.createdAt) : NaN;
  return {
    author: { did: author, name: friendName(p) ?? handle ?? "Someone", handle, avatar: p?.avatar ?? null },
    rkey,
    audience,
    text,
    tmdbId,
    title: show?.title ?? null,
    season,
    episode,
    createdMs: Number.isFinite(created) ? created : null,
    like: likeViewsFor(viewer, [note]).get(`${author}/${rkey}`) ?? null,
    replies: thread.replies,
    partial: thread.partial,
  };
}
