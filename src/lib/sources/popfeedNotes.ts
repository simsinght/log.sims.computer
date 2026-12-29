/**
 * Popfeed text and dated logs, read where they live (social.popfeed.feed.*)
 * and shown as tvlog's own: a review or note with text on a TV show, season
 * or episode is a note (its author's, under their atproto identity), and a
 * dated TV log is a diary entry in its author's History. Nothing is copied
 * into an at.stim.tv.* record and nothing is ever written to Popfeed.
 *
 * Pure: the record -> row rules the ingest (./popfeedIngest.ts, from the
 * network socket and the operator's backfill) applies before anything is
 * stored. Everything that isn't TV, has no text (reviews, notes) or no day
 * (logs), or doesn't name its show is dropped here.
 *
 * The subject trap: a tv_show names the show by identifiers.tmdbId; a
 * tv_season or tv_episode's tmdbId is TMDB's id of that season or episode,
 * and the show is identifiers.tmdbTvSeriesId. A few records carry the
 * non-schema type "tv" (read as the show, unless they also carry a series
 * id and season/episode numbers); "episode" (in the schema, shared with
 * podcasts) is read as a TV episode only when it names a TV series.
 *
 * Erasable TS, no imports (the checks load it under strip-types).
 */

export const POPFEED_REVIEW = "social.popfeed.feed.review";
export const POPFEED_NOTE = "social.popfeed.feed.note";
export const POPFEED_LOG = "social.popfeed.feed.log";
export const POPFEED_TEXT_COLLECTIONS = [POPFEED_REVIEW, POPFEED_NOTE] as const;
export const POPFEED_INGEST_COLLECTIONS = [POPFEED_REVIEW, POPFEED_NOTE, POPFEED_LOG] as const;

export function isPopfeedIngestCollection(c: string): boolean {
  return (POPFEED_INGEST_COLLECTIONS as readonly string[]).includes(c);
}

// Stored text is cut here (the lexicon allows 100,000; tvlog's own notes
// stop at 1,000 graphemes and no reader cuts a longer one).
export const MAX_TEXT = 10_000;

export interface PopfeedSubject {
  tmdbId: number;
  season: number | null;
  episode: number | null;
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A positive integer id, given as a number or a digit string. */
function posId(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,12}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** A season or episode number (0 allowed: specials), number or digit string. */
function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,4}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  return Number.isInteger(n) && n >= 0 && n < 10_000 ? n : null;
}

/**
 * The TV show / season / episode a Popfeed record is about, or null (not
 * TV, or it doesn't say which show). See the header for the trap.
 */
export function popfeedSubject(value: unknown): PopfeedSubject | null {
  if (!isObj(value)) return null;
  const t = value.creativeWorkType;
  const ids = isObj(value.identifiers) ? value.identifiers : {};
  const series = posId(ids.tmdbTvSeriesId);
  const season = num(ids.seasonNumber);
  const episode = num(ids.episodeNumber);
  if (t === "tv_show") {
    const id = posId(ids.tmdbId) ?? series;
    return id === null ? null : { tmdbId: id, season: null, episode: null };
  }
  if (t === "tv_season") {
    // Never tmdbId: that is the season's own TMDB id.
    if (series === null || season === null) return null;
    return { tmdbId: series, season, episode: null };
  }
  if (t === "tv_episode" || t === "episode") {
    if (series === null || season === null || episode === null) return null;
    return { tmdbId: series, season, episode };
  }
  if (t === "tv") {
    if (series !== null && season !== null && episode !== null) return { tmdbId: series, season, episode };
    if (series !== null && season !== null) return { tmdbId: series, season, episode: null };
    const id = posId(ids.tmdbId) ?? series;
    return id === null ? null : { tmdbId: id, season: null, episode: null };
  }
  return null;
}

export interface PopfeedNoteRow extends PopfeedSubject {
  kind: "review" | "note";
  // "" for a review without text (a bare rating): kept as evidence of
  // watching (History), never shown as a note.
  text: string;
  // The review's stars, 1-10 (0 and absent: none). Not shown on note rows
  // (tvlog's notes carry none); kept for a later use.
  rating: number | null;
  spoiler: boolean;
  revisit: boolean;
  // The rkey of the author's own social.popfeed.feed.log this review names
  // (logUri), when it is one; its day is the date the note shows.
  logRkey: string | null;
  createdMs: number;
  // As a History entry (src/lib/appview/watchesStore.ts HISTORY_WATCHES),
  // when no log of the author's dates the same thing: see historyDate.
  historyAt: { ms: number; at: string; precision: "day" | null };
}

/**
 * A review's or note's date as a History entry: its createdAt's day (noon
 * UTC, day precision), however late that was (people check things off long
 * after watching, in every app; tvlog doesn't police its own logs either);
 * undated only without one. Its linked log's day wins (that log is the
 * entry: HISTORY_WATCHES).
 */
export function historyDate(createdMs: number): { ms: number; at: string; precision: "day" | null } {
  if (!(createdMs > 0)) return { ms: 0, at: "", precision: null };
  const d = new Date(createdMs);
  const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 12);
  return { ms, at: new Date(ms).toISOString(), precision: "day" };
}

/** The rkey of `uri` when it is `did`'s own record in `collection`, else null. */
export function ownRkey(uri: unknown, did: string, collection: string): string | null {
  if (typeof uri !== "string") return null;
  const m = /^at:\/\/([^/]+)\/([^/]+)\/([^/?#]+)$/.exec(uri);
  if (!m || m[1] !== did || m[2] !== collection) return null;
  return /^[A-Za-z0-9._:~-]{1,512}$/.test(m[3]) ? m[3] : null;
}

function cleanText(v: unknown): string {
  if (typeof v !== "string") return "";
  // Control characters (but line breaks and tabs) and bidi overrides out, as replies do.
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g, "").trim();
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT) : t;
}

/**
 * A review or note as a row, or null when it isn't kept: not TV, no show,
 * or a note without text. A review without text (a bare rating) is kept:
 * it is evidence of watching (History), never a note (every note read
 * requires text).
 */
export function derivePopfeedNote(did: string, collection: string, value: unknown): PopfeedNoteRow | null {
  if (collection !== POPFEED_REVIEW && collection !== POPFEED_NOTE) return null;
  if (!isObj(value)) return null;
  const subject = popfeedSubject(value);
  if (!subject) return null;
  const text = cleanText(value.text);
  if (!text && collection !== POPFEED_REVIEW) return null;
  const r = value.rating;
  const rating = collection === POPFEED_REVIEW && typeof r === "number" && Number.isInteger(r) && r >= 1 && r <= 10 ? r : null;
  const created = typeof value.createdAt === "string" ? Date.parse(value.createdAt) : NaN;
  return {
    kind: collection === POPFEED_REVIEW ? "review" : "note",
    ...subject,
    text,
    rating,
    spoiler: value.containsSpoilers === true,
    revisit: value.isRevisit === true,
    logRkey: collection === POPFEED_REVIEW ? ownRkey(value.logUri, did, POPFEED_LOG) : null,
    createdMs: Number.isFinite(created) && created > 0 ? created : 0,
    historyAt: historyDate(Number.isFinite(created) && created > 0 ? created : 0),
  };
}

export interface PopfeedLogRow extends PopfeedSubject {
  // experiencedOn, the author's local calendar day.
  day: string;
  // Noon UTC of that day: the day reads the same in every timezone from
  // UTC-11 to UTC+11, and the instant sorts among tvlog's logs.
  dayMs: number;
  revisit: boolean;
}

/** "2026-12-24" when it is a real calendar day, else null. */
export function calendarDay(v: unknown): { day: string; noonMs: number } | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d, 12);
  const back = new Date(ms);
  if (y < 1900 || back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return { day: v, noonMs: ms };
}

// A day this far in the future is a typo, not a watch.
const FUTURE_SLACK_MS = 36 * 60 * 60 * 1000;

/** A dated TV log as a diary row, or null (not TV, no show, no day). */
export function derivePopfeedLog(value: unknown, nowMs: number = Date.now()): PopfeedLogRow | null {
  if (!isObj(value)) return null;
  const subject = popfeedSubject(value);
  if (!subject) return null;
  const day = calendarDay(value.experiencedOn);
  if (!day || day.noonMs > nowMs + FUTURE_SLACK_MS) return null;
  return { ...subject, day: day.day, dayMs: day.noonMs, revisit: value.isRevisit === true };
}

/**
 * The at.stim.tv.log-shaped value a Popfeed episode log is read as by the
 * History readers (records.ts toWatchRecord): day precision, never a note.
 * `$type` keeps its origin so the row's uri names the Popfeed record.
 */
export function logAsWatchValue(row: PopfeedLogRow): Record<string, unknown> {
  return {
    $type: POPFEED_LOG,
    tmdbId: String(row.tmdbId),
    mediaType: "tv",
    ...(row.season !== null ? { season: row.season } : {}),
    ...(row.episode !== null ? { episode: row.episode } : {}),
    watchedAt: new Date(row.dayMs).toISOString(),
    watchedAtPrecision: "day",
    ...(row.revisit ? { rewatch: true } : {}),
  };
}

// tvlog's own log of the same episode counts as the same watch when its
// instant falls on that calendar day in some timezone (UTC-12 .. UTC+14):
// from noon - 26 h to noon + 24 h.
export const SAME_DAY_BEFORE_MS = 26 * 60 * 60 * 1000;
export const SAME_DAY_AFTER_MS = 24 * 60 * 60 * 1000;

/** The operator's denylist (TVLOG_HIDDEN_DIDS): comma- or space-separated DIDs. */
export function parseHiddenDids(raw: string | undefined | null): Set<string> {
  const out = new Set<string>();
  for (const part of (raw ?? "").split(/[\s,]+/)) {
    const d = part.trim();
    if (/^did:[a-z]+:[A-Za-z0-9._:%-]{1,256}$/.test(d)) out.add(d);
  }
  return out;
}
