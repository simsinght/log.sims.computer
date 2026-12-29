/**
 * /profile/notes, the decisions that don't touch the network: which of the
 * owner's logs carry a note and where it is kept, one date order across the
 * three homes, the pages, the filter and the label each entry carries.
 * The wiring (the watch index, the private-notes index, the friends space)
 * is ./ownNotes.ts; scripts/notes-page-check.ts drives this file directly.
 *
 * A log's note has one home (src/lib/atproto/privateNotes.ts): inside the
 * public log, the diary space (Private) or the friends space (Friends). When
 * a note somehow sits in more than one, the narrower wins, as everywhere
 * else (withPrivateNotes): Private, then Friends, then the public text.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */

export type NoteHome = "public" | "friends" | "private";
export type NotesFilter = "all" | NoteHome;

/** Entries per page (and per "Load more"). */
export const NOTES_PAGE_SIZE = 30;

/** The log fields the list needs (an EpisodeWatch from the watch index). */
export interface NoteSource {
  rkey: string;
  watchedAt: string;
  // The public note inside the log, if any.
  note?: string;
}

export interface NoteCandidate<W extends NoteSource> {
  watch: W;
  home: NoteHome;
  // Known without a fetch: the public text, or the private one (the
  // private-notes index). Friends text is fetched per page.
  text?: string;
  // The owner's Popfeed review or note on an episode (src/lib/sources/
  // popfeedNotes.ts): listed like a public note, opened read only.
  popfeed?: true;
  // A Popfeed note on a whole season ("Season 2") or show (no line): what
  // it is on, since its watch's season/episode are placeholders (-1).
  level?: { season: number | null };
  // Its author flagged it as containing spoilers (a Popfeed note): a quiet word, nothing hidden.
  spoiler?: true;
}

/**
 * Newest first: watchedAt descending, logs without a date ("") last, ties by
 * rkey descending (a later log first). A total order, so a keyset cursor
 * never skips or repeats an entry.
 */
export function compareNewest(a: { watchedAt: string; rkey: string }, b: { watchedAt: string; rkey: string }): number {
  if (a.watchedAt !== b.watchedAt) {
    if (a.watchedAt === "") return 1;
    if (b.watchedAt === "") return -1;
    return a.watchedAt < b.watchedAt ? 1 : -1;
  }
  return a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0;
}

/** Every log with a note, its home, newest first. */
export function noteCandidates<W extends NoteSource>(
  watches: readonly W[],
  homes: { privateNotes: ReadonlyMap<string, string>; friends: ReadonlySet<string> },
): NoteCandidate<W>[] {
  const out: NoteCandidate<W>[] = [];
  for (const w of watches) {
    const priv = homes.privateNotes.get(w.rkey);
    if (priv !== undefined && priv.trim()) out.push({ watch: w, home: "private", text: priv });
    else if (homes.friends.has(w.rkey)) out.push({ watch: w, home: "friends" });
    else if (w.note && w.note.trim()) out.push({ watch: w, home: "public", text: w.note });
  }
  return out.sort((a, b) => compareNewest(a.watch, b.watch));
}

/** How many notes each home holds (the filter row shows only when two or more do). */
export function homeCounts(cands: readonly { home: NoteHome }[]): Record<NotesFilter, number> {
  const c: Record<NotesFilter, number> = { all: cands.length, public: 0, friends: 0, private: 0 };
  for (const x of cands) c[x.home]++;
  return c;
}

export function parseNotesFilter(raw: unknown): NotesFilter {
  return raw === "public" || raw === "friends" || raw === "private" ? raw : "all";
}

// --- cursor ---------------------------------------------------------------------

// "<watchedAt>~<rkey>": watchedAt (ISO, or "" undated) never holds "~".
const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;

export function encodeNotesCursor(w: { watchedAt: string; rkey: string }): string {
  return `${w.watchedAt}~${w.rkey}`;
}

export function decodeNotesCursor(raw: string): { watchedAt: string; rkey: string } | null {
  if (raw.length > 600) return null;
  const i = raw.indexOf("~");
  if (i < 0) return null;
  const watchedAt = raw.slice(0, i);
  const rkey = raw.slice(i + 1);
  if (watchedAt !== "" && !/^[0-9TZ:.+-]{4,40}$/.test(watchedAt)) return null;
  if (!RKEY_RE.test(rkey)) return null;
  return { watchedAt, rkey };
}

/**
 * One page: the entries after `cursor` (keyset, so a note added or removed
 * meanwhile never shifts what comes next), `limit` of them, and the cursor
 * for the next page when there is more.
 */
export function notesPage<C extends { watch: { watchedAt: string; rkey: string }; home: NoteHome }>(
  cands: readonly C[],
  opts: { cursor?: string | null; filter?: NotesFilter; limit?: number },
): { items: C[]; cursor?: string } {
  const filter = opts.filter ?? "all";
  const limit = opts.limit ?? NOTES_PAGE_SIZE;
  const list = filter === "all" ? cands : cands.filter((c) => c.home === filter);
  const after = opts.cursor ? decodeNotesCursor(opts.cursor) : null;
  let start = 0;
  if (after) {
    while (start < list.length && compareNewest(list[start].watch, after) <= 0) start++;
  }
  const items = list.slice(start, start + limit);
  const more = start + limit < list.length;
  return { items, ...(more && items.length > 0 ? { cursor: encodeNotesCursor(items[items.length - 1].watch) } : {}) };
}

/** "S2E9 · Episode title" (just "S2E9" without a title). */
export function episodeLine(season: number, episode: number, name?: string | null): string {
  return `S${season}E${episode}${name ? ` · ${name}` : ""}`;
}
