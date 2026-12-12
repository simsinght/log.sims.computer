/**
 * Which /history rows have a note of the owner's, as flags (pure; the reads
 * are src/lib/historyNotes.ts). A row's public note is already flagged from
 * its record (src/lib/history.ts); this adds the notes kept elsewhere: a
 * private note (non-empty text in the private-notes index) or a friends-only
 * note (its rkey in the friends-note metadata index). Only a boolean reaches
 * the page, never the text.
 */
import type { HistoryEntry } from "./history.ts";

/** The rkeys with a private or friends-only note. */
export function notedKeys(
  privateNotes: ReadonlyMap<string, string>,
  friends: ReadonlySet<string>,
): Set<string> {
  const out = new Set(friends);
  for (const [rkey, text] of privateNotes) if (text.trim()) out.add(rkey);
  return out;
}

/** The log's rkey: the last segment of its at:// (or space) URI. */
export function rkeyOfUri(uri: string): string {
  return uri.slice(uri.lastIndexOf("/") + 1);
}

/** `entries` with hasNote set where `keys` holds the log's rkey. */
export function flagNotes<E extends Pick<HistoryEntry, "uri" | "hasNote">>(entries: E[], keys: ReadonlySet<string>): E[] {
  if (keys.size === 0) return entries;
  return entries.map((e) => (!e.hasNote && keys.has(rkeyOfUri(e.uri)) ? { ...e, hasNote: true } : e));
}
