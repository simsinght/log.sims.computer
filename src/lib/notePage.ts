/**
 * /note/<author>/<rkey>: one note, as the signed-in viewer may read it, with
 * everything one does with a note: its likes and replies (public and
 * friends-only notes), and for the author, editing it. The page answers
 * not-found for anything else, so it never says whether a note the viewer
 * can't read exists.
 *
 * Which note (src/lib/notePageCore.ts resolveNote; the same rules as
 * replying, src/lib/repliesServer.ts):
 *  - the viewer's OWN note in whichever home it is kept: public, friends
 *    (their friends space) or private (their diary space), read with their
 *    own session (ownNotes.ownNote, as /profile/notes reads it);
 *  - someone else's FRIENDS-ONLY note: a current tvlog mutual's that the
 *    viewer's own credential just read (friendsNotes friendNoteText);
 *  - else someone else's PUBLIC note: the author's public log with a note
 *    (the index's copy, or one read of the log from their PDS);
 *  - never someone else's private note, never a note whose log is gone.
 * The text is held only for the render (friends text: in memory, minutes,
 * as the notes sections do); nothing here is logged.
 */
import type { Agent } from "@atproto/api";
import { getStore } from "@/lib/appview/service";
import { resolveRouting } from "@/lib/atproto/routing";
import { getSession } from "@/lib/session";
import { resolveNote, type NotePageAudience } from "@/lib/notePageCore";
import { ownNote } from "@/lib/ownNotes";
import { getPublicRecord } from "@/lib/social/remote";
import { friendNoteText } from "@/lib/friendsNotes/server";
import { profilesFor } from "@/lib/friends/server";
import { friendName, isPlausibleDid, isPlausibleRkey } from "@/lib/friends/feed";
import { LOG_COLLECTION, type LikeView } from "@/lib/likes";
import { likeViewsFor } from "@/lib/likesServer";
import { ReplyError, threadFor, type ReplyItem } from "@/lib/repliesServer";
import { getSeasonEpisodesShared, getShowDetailShared } from "@/lib/tmdb";
import { count } from "@/lib/metrics/counters";

export interface NotePageData {
  author: { did: string; name: string; handle: string | null; avatar: string | null };
  rkey: string;
  /** Where it is kept; likes and replies only on "public" and "friends". */
  audience: NotePageAudience;
  text: string;
  /** The viewer wrote it: the page offers editing. */
  own: boolean;
  /** The log's tags, on the viewer's own note only. */
  tags?: string[];
  /** What it is on: the show (title when TMDB answered) and the episode, when the log names one. */
  tmdbId: number;
  title: string | null;
  /** The episode's title (TMDB), when the note is on an episode and TMDB answered. */
  episodeTitle: string | null;
  season: number | null;
  episode: number | null;
  /** The note's date (the log's creation; for your own, when you watched). */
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

/** The note as `viewer` may read it, or null (not found, not readable, someone else's private note, malformed). */
export async function notePageFor(agent: Agent, viewer: string, author: string, rkey: string): Promise<NotePageData | null> {
  const st = store();
  if (!st) return null;
  count("replies.notePages");
  const resolved = await resolveNote(viewer, author, rkey, {
    own: async () => {
      const o = await ownNote(agent as Agent & { did: string }, await resolveRouting(agent, await getSession()), rkey);
      if (!o) return null;
      return {
        audience: o.home,
        text: o.text,
        tmdbId: Number(o.watch.tmdbId),
        season: o.watch.season,
        episode: o.watch.episode,
        at: o.watch.watchedAt || null,
        ...(o.watch.tags && o.watch.tags.length > 0 ? { tags: o.watch.tags } : {}),
      };
    },
    hasFriendsNote: isPlausibleDid(author) && isPlausibleRkey(rkey) && st.hasFriendsNote(author, rkey),
    friendsText: () => friendNoteText(agent, viewer, author, rkey),
    publicLog: () => publicLog(author, rkey),
  });
  if (!resolved) {
    count("replies.notePagesNotFound");
    return null;
  }
  const { audience, text, tmdbId, own } = resolved;
  const social = audience !== "private" ? { author, rkey, audience } : null;
  const [profiles, show, episodes, thread] = await Promise.all([
    profilesFor([author], 800).catch(() => new Map()),
    getShowDetailShared(tmdbId).catch(() => null),
    resolved.season !== null && resolved.episode !== null
      ? getSeasonEpisodesShared(tmdbId, resolved.season).catch(() => [])
      : Promise.resolve([]),
    social
      ? threadFor(agent, viewer, social).catch((err) => {
          // Your own note always opens (its thread may just not be readable yet).
          if (err instanceof ReplyError && err.status === 404 && !own) return null;
          return { replies: [] as ReplyItem[], partial: !(err instanceof ReplyError && err.status === 404) };
        })
      : Promise.resolve({ replies: [] as ReplyItem[], partial: false }),
  ]);
  // Someone else's note was readable a moment ago and the thread says it isn't now (an unfollow in between).
  if (!thread) return null;
  const p = profiles.get(author) ?? null;
  const indexed = st.getAccount(author)?.handle;
  const handle = p?.handle ?? (indexed && indexed !== author ? indexed : null);
  const created = resolved.at ? Date.parse(resolved.at) : NaN;
  return {
    author: { did: author, name: friendName(p) ?? handle ?? "Someone", handle, avatar: p?.avatar ?? null },
    rkey,
    audience,
    text,
    own,
    ...(own && resolved.tags ? { tags: resolved.tags } : {}),
    tmdbId,
    title: show?.title ?? null,
    episodeTitle: episodes.find((e) => e.episodeNumber === resolved.episode)?.name?.trim() || null,
    season: resolved.season,
    episode: resolved.episode,
    createdMs: Number.isFinite(created) ? created : null,
    like: social ? (likeViewsFor(viewer, [social]).get(`${author}/${rkey}`) ?? null) : null,
    replies: thread.replies,
    partial: thread.partial,
  };
}
