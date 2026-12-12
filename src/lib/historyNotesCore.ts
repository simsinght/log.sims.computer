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

/**
 * The shows ("<tmdbId>") and seasons ("<tmdbId>:<season>") holding at least
 * one episode log with a note: the rule the show and season pages' Notes
 * sections use (src/components/ShowNotes.tsx: episode logs with a note,
 * public in the record, else friends-only or private by rkey). Season- and
 * show-level logs aren't listed there, so they don't count here either.
 */
export function notedGroups(
  watches: readonly { rkey: string; tmdbId: string; season: number; note?: string }[],
  keys: ReadonlySet<string>,
): Set<string> {
  const out = new Set<string>();
  for (const w of watches) {
    if ((w.note && w.note.trim()) || keys.has(w.rkey)) {
      out.add(w.tmdbId);
      out.add(`${w.tmdbId}:${w.season}`);
    }
  }
  return out;
}

/** Shows/Seasons rows with hasNote set from `groups` (notedGroups). */
export function flagGroups<R extends { tmdbId: number; season?: number; hasNote?: boolean }>(rows: R[], groups: ReadonlySet<string>): R[] {
  if (groups.size === 0) return rows;
  return rows.map((r) =>
    groups.has(r.season === undefined ? String(r.tmdbId) : `${r.tmdbId}:${r.season}`) ? { ...r, hasNote: true } : r,
  );
}
