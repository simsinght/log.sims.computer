/**
 * Log sheet drafts: what someone has written in the log or edit sheet, kept
 * on the device so it survives closing the sheet, a reload, or a sign-in
 * round trip (the Friends / Private "new sign-in" leaves the page for the
 * PDS and comes back).
 *
 * localStorage, not sessionStorage: an installed iPhone web app can come
 * back from the sign-in in a fresh browsing context (or be reloaded by the
 * system), which loses sessionStorage; localStorage is per origin and per
 * installed app, and every entry here expires (DRAFT_TTL_MS; the return
 * marker much sooner). Drafts are keyed by account (DID), never sent to the
 * server or put in a URL, and cleared on sign-out (clearAllDrafts).
 *
 * Pure apart from the Storage passed in (tests pass a Map-backed one).
 */

export const DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// A sign-in round trip is minutes; a marker older than this is stale.
export const RETURN_TTL_MS = 30 * 60 * 1000;

const PREFIX = "tvlog.logDraft.v1:";
const RETURN_PREFIX = "tvlog.logDraftReturn.v1:";

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

/** What a draft is for: the episode, and for the edit sheet the log. */
export interface DraftTarget {
  tmdbId: number;
  season: number;
  episode: number;
  // The log being edited (the edit sheet); absent for a new log.
  rkey?: string;
}

export interface LogDraft {
  savedAt: number;
  note: string;
  chips: string[];
  // Uncommitted tag text.
  tagDraft: string;
  // New log: whether a date was picked (false: "now").
  dateSet: boolean;
  // The picked (or edited) date as an ISO instant, its precision, and the
  // Year wheel's "Unknown".
  date: string;
  precision: "exact" | "day" | "month" | "year";
  undated: boolean;
  // The note's chosen home, if the person chose one.
  visibility: "public" | "friends" | "private" | null;
  catchUp: boolean;
  expanded: boolean;
  // Edit sheet: the log as it was when editing began (editBase); a draft is
  // only restored onto the same unchanged log.
  base?: string;
}

/** The storage key for `did`'s draft of `t`. */
export function draftKey(did: string, t: DraftTarget): string {
  return `${PREFIX}${did}:${t.tmdbId}:${t.season}:${t.episode}${t.rkey ? `:${t.rkey}` : ""}`;
}

/**
 * Whether a new-log draft holds nothing worth keeping (no note, tags, picked
 * date or catch-up); the edit sheet keeps a draft only while it differs from
 * the log, which the sheet decides.
 */
export function isEmptyDraft(d: Pick<LogDraft, "note" | "chips" | "tagDraft" | "dateSet" | "catchUp">): boolean {
  return !d.note.trim() && d.chips.length === 0 && !d.tagDraft.trim() && !d.dateSet && !d.catchUp;
}

export function saveDraft(store: DraftStorage, key: string, draft: Omit<LogDraft, "savedAt">, now: number): void {
  try {
    store.setItem(key, JSON.stringify({ ...draft, savedAt: now }));
  } catch {
    // Full or blocked storage: the draft just isn't kept.
  }
}

export function loadDraft(store: DraftStorage, key: string, now: number): LogDraft | null {
  let raw: string | null = null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as LogDraft;
    if (typeof d?.savedAt !== "number" || now - d.savedAt > DRAFT_TTL_MS) {
      clearDraft(store, key);
      return null;
    }
    return d;
  } catch {
    clearDraft(store, key);
    return null;
  }
}

export function clearDraft(store: DraftStorage, key: string): void {
  try {
    store.removeItem(key);
  } catch {
    // ignore
  }
}

function keys(store: DraftStorage): string[] {
  const out: string[] = [];
  try {
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k) out.push(k);
    }
  } catch {
    // ignore
  }
  return out;
}

/** Every draft and return marker on the device (sign-out), or only `did`'s. */
export function clearAllDrafts(store: DraftStorage, did?: string): void {
  for (const k of keys(store)) {
    if (!k.startsWith(PREFIX) && !k.startsWith(RETURN_PREFIX)) continue;
    if (did && !k.startsWith(`${PREFIX}${did}:`) && k !== `${RETURN_PREFIX}${did}`) continue;
    clearDraft(store, k);
  }
}

/** Drop expired drafts (any account). */
export function sweepDrafts(store: DraftStorage, now: number): void {
  for (const k of keys(store)) {
    if (k.startsWith(PREFIX)) loadDraft(store, k, now);
  }
}

/**
 * The log as the edit sheet loaded it, as one string: a draft made against
 * it is only restored while the log still reads the same.
 */
export function editBase(w: {
  rkey: string;
  watchedAt: string;
  watchedAtPrecision?: string;
  tags: string[];
  note: string | null;
  notePrivate?: boolean;
  noteFriends?: boolean;
}): string {
  return JSON.stringify([
    w.rkey,
    w.watchedAt,
    w.watchedAtPrecision ?? "",
    [...w.tags].sort(),
    w.note ?? "",
    w.notePrivate === true,
    w.noteFriends === true,
  ]);
}

/**
 * Leaving for sign-in from the sheet: remember where to reopen it. `target`
 * is what the sheet needs to open again (the LogTarget, plus the log's rkey
 * for the edit sheet); `path` is the page to come back to.
 */
export interface DraftReturn<T> {
  path: string;
  target: T;
  rkey?: string;
  at: number;
}

export function markReturn<T>(store: DraftStorage, did: string, r: Omit<DraftReturn<T>, "at">, now: number): void {
  try {
    store.setItem(`${RETURN_PREFIX}${did}`, JSON.stringify({ ...r, at: now }));
  } catch {
    // ignore
  }
}

/**
 * Back on `path` after leaving for sign-in: the sheet to reopen (and the
 * marker is used up), or null. A marker for another page stays until it
 * expires (the person may come back to that page first).
 */
export function takeReturn<T>(store: DraftStorage, did: string, path: string, now: number): DraftReturn<T> | null {
  const key = `${RETURN_PREFIX}${did}`;
  let r: DraftReturn<T> | null = null;
  try {
    const raw = store.getItem(key);
    r = raw ? (JSON.parse(raw) as DraftReturn<T>) : null;
  } catch {
    r = null;
  }
  if (!r) return null;
  if (typeof r.at !== "number" || now - r.at > RETURN_TTL_MS) {
    clearDraft(store, key);
    return null;
  }
  if (r.path !== path) return null;
  clearDraft(store, key);
  return r;
}

/**
 * Whether closing the sheet should ask first ("Discard this note?"): the
 * note holds more than a few words that aren't saved. `saved` is the note as
 * the log has it (the edit sheet) or "" (a new log). A few words means 4 or
 * more; text without spaces (e.g. Japanese, Chinese) counts as more than a
 * few from 20 characters.
 */
export function needsDiscardConfirm(note: string, saved = ""): boolean {
  const text = note.trim();
  if (!text || text === saved.trim()) return false;
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words >= 4) return true;
  const chars = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)).length;
  return !/\s/.test(text) && chars >= 20;
}
