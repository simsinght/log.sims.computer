/**
 * Validation shared by the diary-record edit routes (/api/log/watch), against
 * the at.stim.tv.log lexicon's limits.
 */

import { isWatchPrecision, type WatchPrecision } from "@/lib/watchDate";

// A record key as atproto allows it (diary records use TIDs).
const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;

// The app's note limit, shared by every editor and write route (the log
// sheet, the note editors, POST /api/log, PUT /api/log/watch and
// /api/log/note). The lexicons allow more (at.stim.tv.log#note and
// at.stim.tv.note#text: 3000 graphemes / 30000 bytes); readers never cut a
// longer note, the editors just won't write one. The byte cap is the
// lexicons' own, so a note within the grapheme limit is only refused when no
// record could hold it.
export const MAX_NOTE_GRAPHEMES = 1000;
const MAX_NOTE_BYTES = 30000;
export const MAX_TAGS = 64;
const MAX_TAG_GRAPHEMES = 64;
const MAX_TAG_BYTES = 640;
// A watch can't be later than now; a day of slack covers clock skew and
// time zones.
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;
const EARLIEST = Date.UTC(1900, 0, 1);

export function graphemeCount(s: string): number {
  return Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s),
  ).length;
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

export function parseRkey(raw: unknown): string | null {
  const rkey = typeof raw === "string" ? raw : "";
  if (!RKEY_RE.test(rkey) || rkey === "." || rkey === "..") return null;
  return rkey;
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

export function checkWatchedAt(raw: unknown): Checked<string> {
  if (typeof raw !== "string" || !raw) {
    return { ok: false, error: "Invalid watchedAt" };
  }
  const t = Date.parse(raw);
  if (Number.isNaN(t) || t < EARLIEST) {
    return { ok: false, error: "Invalid watchedAt" };
  }
  if (t > Date.now() + FUTURE_SLACK_MS) {
    return { ok: false, error: "watchedAt is in the future" };
  }
  return { ok: true, value: new Date(t).toISOString() };
}

/**
 * A new log's watchedAt as POST /api/log and /api/log/catch-up take it:
 * absent, null or "" means "watched, date unknown" (value undefined: the
 * record is written without the field); else any parseable instant,
 * normalised to ISO.
 */
export function parseNewWatchedAt(raw: unknown): Checked<string | undefined> {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: undefined };
  if (typeof raw !== "string") return { ok: false, error: "Invalid watchedAt" };
  const t = Date.parse(raw);
  if (Number.isNaN(t)) return { ok: false, error: "Invalid watchedAt" };
  return { ok: true, value: new Date(t).toISOString() };
}

/**
 * watchedAtPrecision as the log routes take it: absent, null or "" means none
 * (watchedAt is exact), else "year" / "month" / "day". The value is not
 * checked against watchedAt (the server can't know the logger's timezone,
 * so it can't tell a period's local start); the client writes it.
 */
export function checkPrecision(raw: unknown): Checked<WatchPrecision | null> {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (!isWatchPrecision(raw)) return { ok: false, error: "Invalid watchedAtPrecision" };
  return { ok: true, value: raw };
}

/**
 * A new log's date fields (POST /api/log, /api/log/catch-up): watchedAt per
 * parseNewWatchedAt, plus watchedAtPrecision per checkPrecision, which needs
 * a watchedAt (a precision on an undated log is refused).
 */
export function parseNewWhen(
  rawAt: unknown,
  rawPrecision: unknown,
): Checked<{ watchedAt?: string; watchedAtPrecision?: WatchPrecision }> {
  const at = parseNewWatchedAt(rawAt);
  if (!at.ok) return at;
  const p = checkPrecision(rawPrecision);
  if (!p.ok) return p;
  if (p.value && !at.value) return { ok: false, error: "watchedAtPrecision needs a watchedAt" };
  return {
    ok: true,
    value: {
      ...(at.value ? { watchedAt: at.value } : {}),
      ...(p.value ? { watchedAtPrecision: p.value } : {}),
    },
  };
}

// Lowercased, trimmed, de-duplicated (as POST /api/log stores them).
export function checkTags(raw: unknown): Checked<string[]> {
  if (!Array.isArray(raw)) return { ok: false, error: "Invalid tags" };
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of raw) {
    if (typeof t !== "string") return { ok: false, error: "Invalid tags" };
    const tag = t.trim().toLowerCase();
    if (!tag || seen.has(tag)) continue;
    if (
      graphemeCount(tag) > MAX_TAG_GRAPHEMES ||
      byteLength(tag) > MAX_TAG_BYTES
    ) {
      return {
        ok: false,
        error: `Tags can be up to ${MAX_TAG_GRAPHEMES} characters.`,
      };
    }
    seen.add(tag);
    out.push(tag);
  }
  if (out.length > MAX_TAGS) {
    return { ok: false, error: `A watch can have up to ${MAX_TAGS} tags.` };
  }
  return { ok: true, value: out };
}

// Trimmed; "" means "no note".
export function checkNote(raw: unknown): Checked<string> {
  if (typeof raw !== "string") return { ok: false, error: "Invalid note" };
  const note = raw.trim();
  if (
    graphemeCount(note) > MAX_NOTE_GRAPHEMES ||
    byteLength(note) > MAX_NOTE_BYTES
  ) {
    return {
      ok: false,
      error: `Notes can be up to ${MAX_NOTE_GRAPHEMES} characters.`,
    };
  }
  return { ok: true, value: note };
}
