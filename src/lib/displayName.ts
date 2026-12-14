/**
 * tvlog's own display name: the optional `displayName` of an account's public
 * at.stim.tv.settings/self record (lexicons §3), shown wherever tvlog names a
 * person, in place of their Bluesky display name.
 *
 *  - parseOwnDisplayName: what Settings accepts from the owner (trimmed, no
 *    line breaks or other control characters, ≤ 64 graphemes and ≤ 640
 *    UTF-8 bytes, the lexicon's limits; empty = unset).
 *  - cleanDisplayName: someone else's value, read off their record, treated
 *    as hostile: control, zero-width and bidi-override characters stripped,
 *    whitespace runs folded, trimmed, capped. Rendered as text only.
 *  - personName: THE resolution order, tvlog name → Bluesky name → handle.
 *
 * Pure (its one import, ./signupProviders.ts, is too): scripts/members-check.ts
 * loads it under Node.
 */
import { SIGNUP_PROVIDERS } from "./signupProviders.ts";

export const DISPLAY_NAME_MAX_GRAPHEMES = 64;
export const DISPLAY_NAME_MAX_BYTES = 640;
/** Raw input longer than this is refused (own) or cut before cleaning (others). */
const RAW_MAX_CHARS = 4_000;

// C0/C1 controls, the zero-width space, soft hyphen and word joiners that
// hide text, the bidi marks/embeddings/overrides/isolates, line/paragraph
// separators, BOM. Not ZWJ / ZWNJ (emoji sequences, many scripts need them).
// eslint-disable-next-line no-control-regex
const HOSTILE = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
// eslint-disable-next-line no-control-regex
const LINE_BREAK = /[\n\r\u000b\u000c\u0085\u2028\u2029]/;

let segmenter: Intl.Segmenter | null = null;
function graphemes(s: string): string[] {
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(s), (g) => g.segment);
}

function utf8Bytes(s: string): number {
  return new TextEncoder().encode(s).length;
}

export type DisplayNameParse =
  | { ok: true; value: string | null }
  | { ok: false; error: string };

/**
 * The owner's input from Settings: a string (or null to clear). Trimmed;
 * empty means unset (Bluesky's name is used). Line breaks are refused; other
 * invisible / direction-changing characters are refused too, so what is
 * saved is exactly what everyone sees.
 */
export function parseOwnDisplayName(raw: unknown): DisplayNameParse {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, error: "Display name must be text" };
  if (raw.length > RAW_MAX_CHARS) return { ok: false, error: "Display name is too long" };
  const v = raw.trim();
  if (!v) return { ok: true, value: null };
  if (LINE_BREAK.test(v)) return { ok: false, error: "Display name can't have line breaks" };
  HOSTILE.lastIndex = 0;
  if (HOSTILE.test(v)) return { ok: false, error: "Display name has characters that can't be shown" };
  if (graphemes(v).length > DISPLAY_NAME_MAX_GRAPHEMES || utf8Bytes(v) > DISPLAY_NAME_MAX_BYTES) {
    return { ok: false, error: `Display name is longer than ${DISPLAY_NAME_MAX_GRAPHEMES} characters` };
  }
  return { ok: true, value: v };
}

/**
 * Someone else's displayName from their settings record → what tvlog shows,
 * or null (not a string, or nothing left). Never throws.
 */
export function cleanDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let v = raw.slice(0, RAW_MAX_CHARS).replace(HOSTILE, " ").replace(/\s+/g, " ").trim();
  if (!v) return null;
  const g = graphemes(v);
  if (g.length > DISPLAY_NAME_MAX_GRAPHEMES) v = g.slice(0, DISPLAY_NAME_MAX_GRAPHEMES).join("").trim();
  while (utf8Bytes(v) > DISPLAY_NAME_MAX_BYTES) v = graphemes(v).slice(0, -1).join("");
  return v || null;
}

// A handle under one of these shared hosts names the person by its first
// label ("mksprout.bsky.social" → "mksprout"); any other (a custom domain:
// "sims.computer") is their name as it stands. The hosts tvlog offers sign-up
// on (src/lib/signupProviders.ts).
const SHARED_HANDLE_HOSTS: readonly string[] = SIGNUP_PROVIDERS.map((p) => p.host.toLowerCase());

// The name a handle stands in for when there is no display name: true = the
// short form above; false = always the full handle.
const SHORT_HANDLE_NAMES = true;

/**
 * The name line for someone with no display name, from their handle: the
 * first label under a shared host, else the whole handle. A DID (no handle
 * resolved) and anything that isn't a dotted handle come back unchanged.
 */
export function handleAsName(handle: string): string;
export function handleAsName(handle: string | null | undefined): string | null;
export function handleAsName(handle: string | null | undefined): string | null {
  if (!handle) return null;
  const h = handle.trim().replace(/^@/, "");
  if (!SHORT_HANDLE_NAMES || h.startsWith("did:")) return handle;
  const lower = h.toLowerCase();
  for (const host of SHARED_HANDLE_HOSTS) {
    if (lower.endsWith(`.${host}`)) {
      const first = h.slice(0, h.length - host.length - 1);
      // Only a single label (not "a.b.bsky.social").
      if (first && !first.includes(".")) return first;
    }
  }
  return h;
}

/** tvlog name → Bluesky name → the handle as a name (handleAsName) (→ null when there is none of them). */
export function personName(p: {
  tvDisplayName?: string | null;
  displayName?: string | null;
  handle?: string | null;
}): string | null {
  return p.tvDisplayName?.trim() || p.displayName?.trim() || handleAsName(p.handle) || null;
}

/** personName for a profile: its display names, else its handle as a name (the shared helper every name line uses). */
export const displayNameFor = personName;

/** Lower-cased for the members directory's search columns (and the query). */
export function searchFold(s: string): string {
  return s.normalize("NFKC").toLowerCase();
}
