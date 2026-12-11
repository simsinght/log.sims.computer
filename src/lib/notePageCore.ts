/**
 * Which note /note/<author>/<rkey> shows, as one decision with its sources
 * passed in (src/lib/notePage.ts wires the real ones), so
 * scripts/replies-check.ts can run it. Pure; relative imports only (with
 * .ts), for Node's strip-types.
 *
 *  - A FRIENDS-ONLY note (the index has its metadata): the viewer's own
 *    (read with their own session), or another's only through
 *    `friendsText`, which answers for a current tvlog mutual whose friends
 *    space the viewer's own credential read (friendsNotes friendNoteText),
 *    and null for anyone else.
 *  - Else a PUBLIC note: the author's public log has a note.
 *  - Never a private note (neither source has it), never a note whose public
 *    log is gone, never a log that isn't TV.
 * Not readable and not there answer the same (null): the page's not-found.
 */
import { deriveWatch, type WatchRow } from "./appview/derive.ts";
import { isPlausibleDid, isPlausibleRkey } from "./friends/feed.ts";
import type { NoteAudience } from "./likes.ts";

export interface NoteSources {
  /** The index holds friends-only note metadata for this log. */
  hasFriendsNote: boolean;
  /** The viewer's own friends-only note text (asked only when viewer === author). */
  ownFriendsText: () => Promise<string | null>;
  /** Another's friends-only note as the viewer may read it (null unless a mutual's, read with the viewer's credential). */
  friendsText: () => Promise<string | null>;
  /** The author's public log record, or null. */
  publicLog: () => Promise<Record<string, unknown> | null>;
}

export interface ResolvedNote {
  audience: NoteAudience;
  text: string;
  tmdbId: number;
  watch: WatchRow;
}

export async function resolveNote(viewer: string, author: string, rkey: string, src: NoteSources): Promise<ResolvedNote | null> {
  if (!isPlausibleDid(author) || !isPlausibleRkey(rkey)) return null;
  const logP = src.publicLog().catch(() => null);
  let audience: NoteAudience | null = null;
  let text: string | null = null;
  if (src.hasFriendsNote) {
    text = (author === viewer ? await src.ownFriendsText() : await src.friendsText())?.trim() || null;
    if (text) audience = "friends";
  }
  const log = await logP;
  const watch = log ? deriveWatch(rkey, log) : null;
  if (!watch || watch.mediaType !== "tv") return null;
  if (!audience && watch.note?.trim()) {
    audience = "public";
    text = watch.note.trim();
  }
  const tmdbId = Number(watch.tmdbId);
  if (!audience || !text || !Number.isInteger(tmdbId) || tmdbId <= 0) return null;
  return { audience, text, tmdbId, watch };
}
