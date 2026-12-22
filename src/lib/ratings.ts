/**
 * Ratings: the user's stars for a show or a season (December 2026), one
 * public record per subject in at.stim.tv.rating, keyed by the subject so a
 * rating is idempotent (putRecord overwrites it on change) and reading or
 * clearing one is a single getRecord / deleteRecord:
 *
 *   show     <tmdbId>                 e.g. 1396
 *   season   <tmdbId>-s<season>       e.g. 1396-s2   (s0 = specials)
 *   episode  <tmdbId>-s<season>e<ep>  e.g. 1396-s1e4 (reserved: the record
 *            and the key already take it; tvlog writes none yet)
 *
 * The same key grammar as favorites (src/lib/favorites.ts), so one parser
 * serves both and an episode rating later is no breaking change.
 *
 * The record: `rating` 1-10 (the UI's 5 stars with halves: 7 = 3.5 stars;
 * Trakt's and Popfeed's scale too; optional since December 2026: a review
 * or a finished date can be saved without stars, and a record carries at
 * least one of the three), an optional finished date written with
 * the diary's watchedAt conventions (finishedAt + finishedAtPrecision,
 * src/lib/watchDate.ts: a coarse date is the period's local start), an
 * optional review, a display copy of the show's title, createdAt (the first
 * rating of this subject, kept on change) and updatedAt (the last change).
 * The heart is not here: it is the subject's favorite (at.stim.tv.favorite*).
 *
 * Review visibility: for now a review is PUBLIC, inside the record
 * (`review`). Whether it should follow the notes' Public / Friends / Private
 * homes is undecided; reviewHome() is the one place that decides, so moving
 * it later (a space record keyed by the same rkey, as notes do) touches the
 * writer and the reader of that one field only.
 *
 * Only relative, import-free-at-runtime modules: the appview's derive step,
 * the API route, the importer and scripts/ratings-check.ts all load this,
 * the last under Node's strip-types.
 */
import { isWatchPrecision, type WatchPrecision } from "./watchDate.ts";

export const RATING_COLLECTION = "at.stim.tv.rating";

/** Stars are stored as an integer 1-10 (half stars). */
export const MIN_RATING = 1;
export const MAX_RATING = 10;
export const MAX_REVIEW_GRAPHEMES = 3000;
const MAX_REVIEW_BYTES = 30000;
const MAX_TITLE_GRAPHEMES = 300;

// TMDB ids and season/episode numbers: the same bound as the routes' parseRouteInt.
const MAX_NUMBER = 999_999_999;

export interface RatingSubject {
  tmdbId: number;
  // null: the show.
  season: number | null;
  // null: a show or season. Reserved for episode ratings (none written yet).
  episode: number | null;
}

export type RatingKind = "show" | "season" | "episode";

export function ratingKind(s: RatingSubject): RatingKind {
  return s.season === null ? "show" : s.episode === null ? "season" : "episode";
}

/** Which kinds tvlog writes today (the routes and the importer refuse others). */
export const WRITABLE_RATING_KINDS: readonly RatingKind[] = ["show", "season"];

export interface Rating extends RatingSubject {
  rkey: string;
  // 1-10; null: no stars (a review or a finished date alone). Readers that
  // show or average stars skip these.
  rating: number | null;
  // "" when none.
  finishedAt: string;
  finishedAtPrecision?: WatchPrecision;
  // null when none (or, later, when it lives elsewhere: see reviewHome).
  review: string | null;
  title: string | null;
  createdAt: string;
  updatedAt: string;
  // Date.parse(updatedAt || createdAt), 0 when unparseable.
  updatedMs: number;
}

/** Where a review is kept. One answer today; see the header. */
export type ReviewHome = "public";
export function reviewHome(): ReviewHome {
  return "public";
}

/** The record key for a subject (see the header). */
export function ratingRkey(s: RatingSubject): string {
  if (s.season === null) return String(s.tmdbId);
  if (s.episode === null) return `${s.tmdbId}-s${s.season}`;
  return `${s.tmdbId}-s${s.season}e${s.episode}`;
}

const RKEY = /^([1-9]\d{0,8})(?:-s(0|[1-9]\d{0,8})(?:e(0|[1-9]\d{0,8}))?)?$/;

/** The subject a record key names, or null when it isn't one of ours. */
export function parseRatingRkey(rkey: string): RatingSubject | null {
  const m = RKEY.exec(rkey);
  if (!m) return null;
  return {
    tmdbId: Number(m[1]),
    season: m[2] === undefined ? null : Number(m[2]),
    episode: m[3] === undefined ? null : Number(m[3]),
  };
}

function isCount(v: unknown, min: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= MAX_NUMBER;
}

function toNumber(raw: unknown): number | null | "invalid" {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw === "number") return raw;
  if (typeof raw === "string" && /^(0|[1-9]\d{0,8})$/.test(raw)) return Number(raw);
  return "invalid";
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * A subject from an API request (JSON numbers or query-string digits).
 * `mediaType`, when sent, must be "tv". Episodes are refused until tvlog
 * rates them (`allowEpisode` lets readers name one).
 */
export function parseRatingSubject(
  input: { tmdbId?: unknown; season?: unknown; episode?: unknown; mediaType?: unknown },
  opts: { allowEpisode?: boolean } = {},
): Checked<RatingSubject> {
  if (input.mediaType !== undefined && input.mediaType !== null && input.mediaType !== "tv") {
    return { ok: false, error: "Only TV shows can be rated" };
  }
  const tmdbId = toNumber(input.tmdbId);
  if (tmdbId === null || tmdbId === "invalid" || !isCount(tmdbId, 1)) return { ok: false, error: "Invalid tmdbId" };
  const season = toNumber(input.season);
  if (season === "invalid" || (season !== null && !isCount(season, 0))) return { ok: false, error: "Invalid season" };
  const episode = toNumber(input.episode);
  if (episode === "invalid" || (episode !== null && !isCount(episode, 0))) return { ok: false, error: "Invalid episode" };
  if (episode !== null && season === null) return { ok: false, error: "An episode needs a season" };
  if (episode !== null && !opts.allowEpisode) return { ok: false, error: "Episodes can't be rated yet" };
  return { ok: true, value: { tmdbId, season, episode } };
}

/** 1-10, an integer. */
export function isRatingValue(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= MIN_RATING && v <= MAX_RATING;
}

function graphemes(s: string): string[] {
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s), (g) => g.segment);
}

function graphemeCount(s: string): number {
  return graphemes(s).length;
}

function clip(s: string, max: number): string {
  const g = graphemes(s);
  return g.length > max ? g.slice(0, max).join("") : s;
}

/** A review from a request: trimmed; "" (or absent) is none. */
export function checkReview(raw: unknown): Checked<string> {
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, error: "Invalid review" };
  const review = raw.trim();
  if (graphemeCount(review) > MAX_REVIEW_GRAPHEMES || new TextEncoder().encode(review).length > MAX_REVIEW_BYTES) {
    return { ok: false, error: `Reviews can be up to ${MAX_REVIEW_GRAPHEMES} characters.` };
  }
  return { ok: true, value: review };
}

// A finished date can't be later than now; a day of slack covers clock skew
// and time zones (the diary's rule, src/lib/watchEdit.ts).
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;
const EARLIEST = Date.UTC(1900, 0, 1);

/**
 * A finished date from a request: absent / null / "" is none; otherwise an
 * ISO instant (normalised), with an optional coarse precision that needs it.
 */
export function checkFinished(
  rawAt: unknown,
  rawPrecision: unknown,
  now: number = Date.now(),
): Checked<{ finishedAt?: string; finishedAtPrecision?: WatchPrecision }> {
  const none = rawAt === undefined || rawAt === null || rawAt === "";
  const pNone = rawPrecision === undefined || rawPrecision === null || rawPrecision === "";
  if (!pNone && !isWatchPrecision(rawPrecision)) return { ok: false, error: "Invalid finishedAtPrecision" };
  if (none) {
    return pNone ? { ok: true, value: {} } : { ok: false, error: "finishedAtPrecision needs a finishedAt" };
  }
  if (typeof rawAt !== "string") return { ok: false, error: "Invalid finishedAt" };
  const t = Date.parse(rawAt);
  if (Number.isNaN(t) || t < EARLIEST || t > now + FUTURE_SLACK_MS) return { ok: false, error: "Invalid finishedAt" };
  return {
    ok: true,
    value: {
      finishedAt: new Date(t).toISOString(),
      ...(pNone ? {} : { finishedAtPrecision: rawPrecision as WatchPrecision }),
    },
  };
}

export interface RatingInput {
  // Absent / null: no stars.
  rating?: number | null;
  finishedAt?: string;
  finishedAtPrecision?: WatchPrecision;
  review?: string;
  title?: string | null;
}

/**
 * The record the app writes. `previous` is the stored value being
 * overwritten (its createdAt is kept), or null for a first rating.
 */
export function buildRatingRecord(
  s: RatingSubject,
  input: RatingInput,
  previous: Record<string, unknown> | null = null,
  now: Date = new Date(),
): Record<string, unknown> {
  const stamp = now.toISOString();
  const title = clip(input.title?.trim() ?? "", MAX_TITLE_GRAPHEMES);
  const kept = typeof previous?.createdAt === "string" && !Number.isNaN(Date.parse(previous.createdAt)) ? previous.createdAt : stamp;
  const review = input.review?.trim() ?? "";
  return {
    $type: RATING_COLLECTION,
    tmdbId: String(s.tmdbId),
    ...(s.season !== null ? { season: s.season } : {}),
    ...(s.episode !== null ? { episode: s.episode } : {}),
    ...(input.rating ? { rating: input.rating } : {}),
    ...(input.finishedAt ? { finishedAt: input.finishedAt } : {}),
    ...(input.finishedAt && input.finishedAtPrecision ? { finishedAtPrecision: input.finishedAtPrecision } : {}),
    ...(review && reviewHome() === "public" ? { review } : {}),
    ...(title ? { title } : {}),
    createdAt: kept,
    updatedAt: stamp,
  };
}

/**
 * Whether a record built from this input would say anything: stars, a
 * review or a finished date. One with none is not written (the route
 * clears the subject's record instead).
 */
export function ratingHasContent(input: { rating?: number | null; review?: string; finishedAt?: string }): boolean {
  return Boolean(input.rating) || Boolean(input.review?.trim()) || Boolean(input.finishedAt);
}

/**
 * The rating sheet's Save (src/components/RatingSheet.tsx), never needing
 * stars: enabled by stars, a review, or episodes to mark (`marks`: the
 * show's chosen season with a date, or a one-season show's Finished date;
 * `willMark`: a season's remaining episodes, at a date set or changed
 * here). A date alone, with nothing to mark, enables nothing and writes
 * nothing. The rating record is written only for stars or a review (a
 * changed date goes into it then), or when stored stars were taken away
 * (`starsRemoved`: the record is written without `rating`, or cleared when
 * nothing else is left; always, even beside marking).
 */
export function ratingSheetSave(s: {
  stars: number;
  review: string;
  dateChanged: boolean;
  marks: boolean;
  willMark: number;
  starsRemoved?: boolean;
}): { canSave: boolean; putsRecord: boolean } {
  const own = s.stars > 0 || s.review.trim() !== "" || Boolean(s.starsRemoved);
  return {
    canSave: own || s.marks || (s.dateChanged && s.willMark > 0),
    putsRecord: own,
  };
}

/**
 * A stored record as a Rating, or null when it isn't a usable one: not an
 * object, no valid tmdbId, a rating present but outside 1-10, none of
 * rating / review / finishedAt, an episode without a season, or a key that
 * doesn't match its fields (the app finds a rating by key, so a mismatched
 * one could never be changed or cleared here).
 */
export function toRating(rkey: string, value: unknown): Rating | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.season !== undefined && typeof v.season !== "number") return null;
  if (v.episode !== undefined && typeof v.episode !== "number") return null;
  const parsed = parseRatingSubject(
    { tmdbId: typeof v.tmdbId === "string" ? v.tmdbId : undefined, season: v.season, episode: v.episode },
    { allowEpisode: true },
  );
  if (!parsed.ok) return null;
  if (ratingRkey(parsed.value) !== rkey) return null;
  if (v.rating !== undefined && v.rating !== null && !isRatingValue(v.rating)) return null;
  const rating = isRatingValue(v.rating) ? v.rating : null;
  const finishedAt = typeof v.finishedAt === "string" && !Number.isNaN(Date.parse(v.finishedAt)) ? v.finishedAt : "";
  const precision = finishedAt && isWatchPrecision(v.finishedAtPrecision) ? v.finishedAtPrecision : undefined;
  const review = typeof v.review === "string" && v.review.trim() ? v.review : null;
  if (rating === null && !review && !finishedAt) return null;
  const createdAt = typeof v.createdAt === "string" ? v.createdAt : "";
  const updatedAt = typeof v.updatedAt === "string" ? v.updatedAt : createdAt;
  const t = Date.parse(updatedAt);
  return {
    ...parsed.value,
    rkey,
    rating,
    finishedAt,
    ...(precision ? { finishedAtPrecision: precision } : {}),
    review,
    title: typeof v.title === "string" && v.title.trim() ? v.title : null,
    createdAt,
    updatedAt,
    updatedMs: Number.isNaN(t) ? 0 : t,
  };
}

/** Stars for display: 7 -> 3.5. */
export function ratingStars(rating: number): number {
  return rating / 2;
}

/** "3.5" / "4" (stars, for labels). */
export function starsLabel(rating: number): string {
  const s = ratingStars(rating);
  return Number.isInteger(s) ? String(s) : s.toFixed(1);
}
