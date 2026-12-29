/**
 * The pure parts of the Notes section (src/lib/notesHere.ts reads; this is
 * shared with the client, src/components/NotesTabs.tsx): the row shape, the
 * preview rule, merging the Following tab's two halves.
 */
import type { WatchPrecision } from "./watchDate.ts";

export interface HereNote {
  key: string;
  author: string;
  rkey: string;
  text: string;
  // When (ISO): the watch for a public note, the last write for a friends-only one.
  at: string;
  atPrecision?: WatchPrecision;
  // Episode label on show and season pages ("S2 · E4 — Title").
  label?: string;
  // The author, on friends' notes.
  name?: string;
  avatar?: string | null;
  home: "public" | "friends" | "private";
  // The viewer's own note shown among other people's (the All tab): its
  // row names where it is kept when that isn't public.
  own?: boolean;
  tags?: string[];
  // Its author flagged the text as a spoiler (a Popfeed review or note):
  // a list row says so instead of showing it; the note's page shows it on a tap.
  spoiler?: boolean;
}

// How many rows the page sections preview.
export const PREVIEW_ROWS = 3;

/** Two lists merged, newest first, each note once. */
export function mergeNotes(a: readonly HereNote[], b: readonly HereNote[]): HereNote[] {
  const seen = new Set<string>();
  const out: HereNote[] = [];
  for (const it of [...a, ...b]) {
    if (seen.has(it.key)) continue;
    seen.add(it.key);
    out.push(it);
  }
  return out.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : x.key < y.key ? -1 : 1));
}

/**
 * The preview: newest first, at most PREVIEW_ROWS, one per person while
 * that still fills it; when fewer people wrote here, their next-newest notes
 * fill the rest (newest first), so a page with one prolific friend doesn't
 * look empty.
 */
export function previewRows(items: readonly HereNote[]): HereNote[] {
  const out: HereNote[] = [];
  const people = new Set<string>();
  for (const it of items) {
    if (people.has(it.author)) continue;
    people.add(it.author);
    out.push(it);
    if (out.length >= PREVIEW_ROWS) return out;
  }
  for (const it of items) {
    if (out.length >= PREVIEW_ROWS) break;
    if (!out.includes(it)) out.push(it);
  }
  return out.sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
}

