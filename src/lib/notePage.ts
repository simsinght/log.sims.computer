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
import { getSeasonEpisodesShared, getShowDetailShared, tmdbImageUrl } from "@/lib/tmdb";

// The header still as wide as the episode page's; the poster at the size a
// quarter-width column needs on a phone (3x).
const HEADER_IMAGE_SIZE = "w1280";
const POSTER_SIZE = "w342";
import { count } from "@/lib/metrics/counters";
import { personHistoryIndexed } from "@/lib/social/person";
import { handleAsName } from "@/lib/displayName";
import { popfeedReadOn } from "@/lib/sources/read";
import { hiddenDids } from "@/lib/sources/popfeedIngest";

export interface NotePageData {
  author: { did: string; name: string; handle: string | null; avatar: string | null };
  rkey: string;
  /** Where it is kept; likes and replies only on "public" and "friends". */
  audience: NotePageAudience;
  text: string;
  /** The viewer wrote it: the page offers editing. */
  own: boolean;
  /** The log's tags (yours; or someone else's, from their public log record). */
  tags?: string[];
  /**
   * Where a tag leads: your own /history (own), the author's history filtered
   * by it ("person": the index holds them, so their history has filters), or
   * nowhere ("none": their history is the plain list).
   */
  tagLinks: "own" | "person" | "none";
  /** What it is on: the show (title when TMDB answered) and the episode, when the log names one. */
  tmdbId: number;
  title: string | null;
  /** The episode's title (TMDB), when the note is on an episode and TMDB answered. */
  episodeTitle: string | null;
  /** TMDB's name for the note's season ("Season 2", "Specials", "Book Two: Earth"), when it is on one and TMDB answered. */
  seasonName: string | null;
  season: number | null;
  episode: number | null;
  /** When the log says it was watched (ISO), and how much of it is known; null undated. */
  watchedAt: string | null;
  precision: "day" | "month" | "year" | null;
  rewatch: boolean;
  /** The header art (TMDB): the episode still, else the show's backdrop; the show's (or season's) poster. */
  stillUrl: string | null;
  posterUrl: string | null;
  like: LikeView | null;
  replies: ReplyItem[];
  /** Some friends' replies weren't read in time (the page asks again). */
  partial: boolean;
  /**
   * A Popfeed review or note shown as a note (src/lib/sources/popfeedNotes.ts):
   * read only here (no edit, heart or replies: those records name an
   * at.stim.tv.log), never labelled as Popfeed's.
   */
  readOnly?: boolean;
  /** Its author flagged the text as containing spoilers: a quiet word on the page, the text shown. */
  spoiler?: boolean;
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
        tmdbId: Number(o.tmdbId),
        season: o.season,
        episode: o.episode,
        at: o.watchedAt || null,
        ...(o.watchedAtPrecision ? { precision: o.watchedAtPrecision } : {}),
        ...(o.tags && o.tags.length > 0 ? { tags: o.tags } : {}),
      };
    },
    hasFriendsNote: isPlausibleDid(author) && isPlausibleRkey(rkey) && st.hasFriendsNote(author, rkey),
    friendsText: () => friendNoteText(agent, viewer, author, rkey),
    publicLog: () => publicLog(author, rkey),
  });
  if (!resolved) {
    const pf = popfeedNotePage(author, rkey);
    if (pf) return pf;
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
  const ep = episodes.find((e) => e.episodeNumber === resolved.episode) ?? null;
  // The poster: the season's when the note is on an episode or a season and
  // TMDB has one (it is the art for that run of episodes), else the show's.
  const seasonInfo = resolved.season !== null ? (show?.seasons.find((s) => s.seasonNumber === resolved.season) ?? null) : null;
  const seasonPoster = seasonInfo?.posterPath ?? null;
  const rewatch =
    resolved.rewatch ?? (st.recordValue(author, LOG_COLLECTION, rkey)?.value as { rewatch?: unknown } | undefined)?.rewatch === true;
  return {
    author: { did: author, name: friendName(p) ?? handleAsName(handle) ?? "Someone", handle, avatar: p?.avatar ?? null },
    rkey,
    audience,
    text,
    own,
    ...(resolved.tags ? { tags: resolved.tags } : {}),
    tagLinks: own ? "own" : personHistoryIndexed(author) ? "person" : "none",
    tmdbId,
    title: show?.title ?? null,
    episodeTitle: ep?.name?.trim() || null,
    seasonName: seasonInfo?.name?.trim() || null,
    season: resolved.season,
    episode: resolved.episode,
    watchedAt: resolved.at,
    precision: resolved.precision ?? null,
    rewatch,
    stillUrl: tmdbImageUrl(ep?.stillPath ?? null, HEADER_IMAGE_SIZE) ?? tmdbImageUrl(show?.backdropPath ?? null, HEADER_IMAGE_SIZE),
    posterUrl: tmdbImageUrl(seasonPoster ?? show?.posterPath ?? null, POSTER_SIZE),
    like: social ? (likeViewsFor(viewer, [social]).get(`${author}/${rkey}`) ?? null) : null,
    replies: thread.replies,
    partial: thread.partial,
  };
}

/**
 * A Popfeed review or note with text (the index's pf_notes, any author on the
 * network) as a note's page: when no tvlog note answers at this key. Its
 * date is its linked log's day, else none (a review's createdAt is often
 * years after the watch). Read only. Null with TVLOG_POPFEED=off or for a
 * hidden account.
 */
async function popfeedNotePage(author: string, rkey: string): Promise<NotePageData | null> {
  const st = store();
  if (!st || !popfeedReadOn() || !isPlausibleDid(author) || !isPlausibleRkey(rkey) || hiddenDids().has(author)) return null;
  let n: ReturnType<NonNullable<typeof st>["popfeedNote"]> = null;
  try {
    n = st.popfeedNote(author, rkey);
  } catch {
    n = null;
  }
  if (!n) return null;
  const [profiles, show, episodes] = await Promise.all([
    profilesFor([author], 800).catch(() => new Map()),
    getShowDetailShared(n.tmdbId).catch(() => null),
    n.season !== null && n.episode !== null ? getSeasonEpisodesShared(n.tmdbId, n.season).catch(() => []) : Promise.resolve([]),
  ]);
  const p = profiles.get(author) ?? null;
  const indexed = st.getAccount(author)?.handle;
  const handle = p?.handle ?? (indexed && indexed !== author ? indexed : null);
  const ep = episodes.find((e) => e.episodeNumber === n.episode) ?? null;
  const seasonInfo = n.season !== null ? (show?.seasons.find((s) => s.seasonNumber === n.season) ?? null) : null;
  const seasonPoster = seasonInfo?.posterPath ?? null;
  return {
    author: { did: author, name: friendName(p) ?? handleAsName(handle) ?? "Someone", handle, avatar: p?.avatar ?? null },
    rkey,
    audience: "public",
    text: n.text,
    own: false,
    tagLinks: "none",
    tmdbId: n.tmdbId,
    title: show?.title ?? null,
    episodeTitle: ep?.name?.trim() || null,
    seasonName: seasonInfo?.name?.trim() || null,
    season: n.season,
    episode: n.episode,
    watchedAt: n.dayPrecision ? new Date(n.atMs).toISOString() : null,
    precision: n.dayPrecision ? "day" : null,
    rewatch: n.revisit,
    stillUrl: tmdbImageUrl(ep?.stillPath ?? null, HEADER_IMAGE_SIZE) ?? tmdbImageUrl(show?.backdropPath ?? null, HEADER_IMAGE_SIZE),
    posterUrl: tmdbImageUrl(seasonPoster ?? show?.posterPath ?? null, POSTER_SIZE),
    like: null,
    replies: [],
    partial: false,
    readOnly: true,
    ...(n.spoiler ? { spoiler: true } : {}),
  };
}
