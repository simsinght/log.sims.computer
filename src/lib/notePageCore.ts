/**
 * Which note /note/<author>/<rkey> shows, as one decision with its sources
 * passed in (src/lib/notePage.ts wires the real ones), so
 * scripts/replies-check.ts can run it. Pure; relative imports only (with
 * .ts), for Node's strip-types.
 *
 *  - The viewer's OWN note: whichever home it is kept in (public, friends,
 *    private), read with their own session (`own`); never through the
 *    other sources.
 *  - Someone else's FRIENDS-ONLY note (the index has its metadata): only
 *    through `friendsText`, which answers for a current tvlog mutual whose
 *    friends space the viewer's own credential read (friendsNotes
 *    friendNoteText), and null for anyone else.
 *  - Else someone else's PUBLIC note: the author's public log has a note.
 *  - Someone else's private note: never (neither source has it). Never a
 *    note whose log is gone, never a log that isn't TV.
 * Not readable and not there answer the same (null): the page's not-found.
 */
import { deriveWatch } from "./appview/derive.ts";
import { isPlausibleDid, isPlausibleRkey } from "./friends/feed.ts";
import type { NoteAudience } from "./likes.ts";

/** Where a note is kept, as the page treats it: likes and replies only on public and friends ones. */
export type NotePageAudience = NoteAudience | "private";

export interface OwnNoteSource {
  audience: NotePageAudience;
  text: string;
  tmdbId: number;
  season: number | null;
  episode: number | null;
  /** When it was watched (ISO), the date the page shows. */
  at: string | null;
  /** How much of `at` is known ("day", "month", "year"; absent = exact). */
  precision?: "day" | "month" | "year";
  /** The log's tags (the author's own view only). */
  tags?: string[];
}

export interface NoteSources {
  /** The viewer's own note in any home (asked only when viewer === author). */
  own: () => Promise<OwnNoteSource | null>;
  /** The index holds friends-only note metadata for this log. */
  hasFriendsNote: boolean;
  /** Another's friends-only note as the viewer may read it (null unless a mutual's, read with the viewer's credential). */
  friendsText: () => Promise<string | null>;
  /** The author's public log record, or null. */
  publicLog: () => Promise<Record<string, unknown> | null>;
}

export interface ResolvedNote {
  audience: NotePageAudience;
  text: string;
  tmdbId: number;
  season: number | null;
  episode: number | null;
  at: string | null;
  precision?: "day" | "month" | "year";
  /** The log is a rewatch (when the log said so). */
  rewatch?: boolean;
  /** The viewer wrote it (the page offers editing). */
  own: boolean;
  /**
   * The log's tags. Yours: from your own log. Someone else's: from their
   * PUBLIC log record, where tags always live (a friends-only note keeps only
   * its text in the friends space; the log and its tags are public either
   * way), so showing them exposes nothing that isn't public.
   */
  tags?: string[];
}

// Tags read off someone's public log: strings, trimmed, distinct, at most this many.
const NOTE_TAGS_MAX = 20;

/** The tags on a public log record (the lexicon's `tags`), cleaned; [] when none. */
export function publicLogTags(log: Record<string, unknown>): string[] {
  const raw = Array.isArray(log.tags) ? log.tags : [];
  const out: string[] = [];
  for (const t of raw) {
    if (typeof t !== "string") continue;
    const v = t.trim();
    if (v && v.length <= 640 && !out.includes(v)) out.push(v);
    if (out.length >= NOTE_TAGS_MAX) break;
  }
  return out;
}

export async function resolveNote(viewer: string, author: string, rkey: string, src: NoteSources): Promise<ResolvedNote | null> {
  if (!isPlausibleDid(author) || !isPlausibleRkey(rkey)) return null;
  if (author === viewer) {
    const o = await src.own().catch(() => null);
    const text = o?.text.trim();
    if (!o || !text || !Number.isInteger(o.tmdbId) || o.tmdbId <= 0) return null;
    return { ...o, text, own: true };
  }
  const logP = src.publicLog().catch(() => null);
  let audience: NoteAudience | null = null;
  let text: string | null = null;
  if (src.hasFriendsNote) {
    text = (await src.friendsText().catch(() => null))?.trim() || null;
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
  const tags = log ? publicLogTags(log) : [];
  return {
    audience,
    text,
    tmdbId,
    season: watch.season,
    episode: watch.episode,
    at: watch.watchedAt || null,
    ...(watch.watchedAtPrecision ? { precision: watch.watchedAtPrecision } : {}),
    rewatch: watch.rewatch,
    own: false,
    ...(tags.length > 0 ? { tags } : {}),
  };
}
