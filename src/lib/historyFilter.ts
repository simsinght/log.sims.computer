/**
 * /history's search and filters, as the URL carries them and both sides read
 * them: `?q=` (text), `?tag=` (repeatable: any of them), `?binge=` (a set
 * of binge levels 1-4, comma-separated: "2,3"; "any" is all four; the older
 * single stage names, smoldering / flickering / kindling / fire, still name
 * their level, so old links pick the same drawing), `?genre=`, `?rating=`
 * (your rating at least this, 1-10, or "rated": any rating). Pure, no I/O: the page, the API routes and
 * the client share it, and scripts/history-filters-check.ts tests it. The
 * matching itself is src/lib/historySearch.ts (server only).
 *
 * Only relative imports (with .ts extensions), so the check can load it
 * under Node's native TS strip-types.
 */
import { BINGE_STAGES, type BingeLevel } from "./showStats.ts";
import { parseGenres } from "./showGenres.ts";

/**
 * The binge levels a log's season (or show) must be at: distinct, ascending,
 * 1-4, never empty (no binge filter is null). All four is "binged at any level".
 */
export type BingeFilter = BingeLevel[];

export const ALL_BINGE_LEVELS: readonly BingeLevel[] = [1, 2, 3, 4];

export interface HistoryFilter {
  // Trimmed, whitespace collapsed; "" = no search.
  q: string;
  // Lowercase, distinct, in the order given; [] = no tag filter.
  tags: string[];
  binge: BingeFilter | null;
  // Genre keys (./showGenres.ts: TMDB ids, "anime"), each one narrowing
  // (AND); [] = no genre filter. `?genre=16,anime`.
  genres: string[];
  // Your rating (src/lib/ratings.ts): at least this on the 1-10 scale, or
  // "rated" (any rating); null = no rating filter. Only what is rated
  // itself matches, no inheritance: a season by its own rating (Seasons
  // view), a show by its own (Shows view); Episodes never (episodes have no
  // ratings yet). `?rating=8` / `?rating=rated`.
  rating: RatingFilter | null;
  // Only what is one of your favorites itself (the heart), no inheritance:
  // a show on Shows, a season on Seasons, an episode on Episodes. `?liked=1`.
  liked: boolean;
}

export type RatingFilter = number | "rated";

export const NO_FILTER: HistoryFilter = { q: "", tags: [], binge: null, genres: [], rating: null, liked: false };

/** `?rating=`: an integer 1-10 or "rated"; anything else is no filter. */
export function parseRatingFilter(raw: string | null): RatingFilter | null {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "rated") return "rated";
  if (!/^(10|[1-9])$/.test(v)) return null;
  return Number(v);
}

/** Whether a rating (1-10, undefined when none) passes the rating filter. */
export function ratingMatches(rating: number | undefined, f: RatingFilter | null): boolean {
  if (f === null) return true;
  if (rating === undefined) return false;
  return f === "rated" || rating >= f;
}

/** "Rated", "4 stars and up", "3.5 stars and up": the filter in words. */
export function ratingFilterLabel(f: RatingFilter): string {
  if (f === "rated") return "Rated";
  const s = f / 2;
  return `${Number.isInteger(s) ? s : s.toFixed(1)} ${s === 1 ? "star" : "stars"} and up`;
}

// Bounds on what a URL may ask for (anything longer is cut, not refused).
export const Q_MAX = 100;
export const TAGS_MAX = 20;
// The lexicon's tag bound (maxLength 640 bytes, 64 graphemes).
const TAG_MAX = 640;

// A `?binge=` URL never names more than this many parts (anything after is ignored).
const BINGE_PARTS_MAX = 8;

/**
 * One `?binge=` part as levels: "1"-"4", "any" (all four), or a stage's name
 * (an older link: "kindling" is level 3); anything else, none.
 */
function bingePart(raw: string): BingeLevel[] {
  const v = raw.trim().toLowerCase();
  if (v === "any") return [...ALL_BINGE_LEVELS];
  if (/^[1-4]$/.test(v)) return [Number(v) as BingeLevel];
  const i = (BINGE_STAGES as readonly string[]).indexOf(v);
  return i >= 0 ? [(i + 1) as BingeLevel] : [];
}

/** The set the `?binge=` values name (comma-separated, repeatable), or null when none is valid. */
export function parseBinge(values: readonly string[]): BingeFilter | null {
  const parts = values.flatMap((v) => v.split(",")).slice(0, BINGE_PARTS_MAX);
  const set = new Set<BingeLevel>();
  for (const p of parts) for (const l of bingePart(p)) set.add(l);
  return set.size > 0 ? [...set].sort((a, b) => a - b) : null;
}

/** The canonical `?binge=` value: "any" for all four, else the levels ("2,3"). */
export function bingeParam(b: BingeFilter): string {
  return b.length === ALL_BINGE_LEVELS.length ? "any" : b.join(",");
}

/** `b` with `level` switched on or off (null when nothing is left). */
export function toggleBingeLevel(b: BingeFilter | null, level: BingeLevel): BingeFilter | null {
  const set = new Set(b ?? []);
  if (set.has(level)) set.delete(level);
  else set.add(level);
  return set.size > 0 ? [...set].sort((x, y) => x - y) : null;
}

/** Whether every level is chosen ("binged at any level"). */
export function isAllBinge(b: BingeFilter | null): boolean {
  return b !== null && b.length === ALL_BINGE_LEVELS.length;
}

interface ParamsLike {
  get(name: string): string | null;
  getAll(name: string): string[];
}

/** The filter a query string asks for; anything malformed is just left out. */
export function parseHistoryFilter(params: ParamsLike): HistoryFilter {
  const q = (params.get("q") ?? "").replace(/\s+/g, " ").trim().slice(0, Q_MAX);
  const tags: string[] = [];
  for (const raw of params.getAll("tag")) {
    const t = raw.trim().toLowerCase();
    if (t && t.length <= TAG_MAX && !tags.includes(t)) tags.push(t);
    if (tags.length >= TAGS_MAX) break;
  }
  const binge = parseBinge(params.getAll("binge"));
  const genres = parseGenres(params.getAll("genre"));
  const rating = parseRatingFilter(params.get("rating"));
  const liked = params.get("liked") === "1";
  return { q, tags, binge, genres, rating, liked };
}

/** Next's page `searchParams` object as a ParamsLike. */
export function paramsFromRecord(
  rec: Record<string, string | string[] | undefined>
): ParamsLike {
  const all = (k: string) => {
    const v = rec[k];
    return v === undefined ? [] : Array.isArray(v) ? v : [v];
  };
  return { get: (k) => all(k)[0] ?? null, getAll: all };
}

/** The query string for `f` (no leading "?"), in one canonical order; "" when nothing is set. */
export function filterQuery(f: HistoryFilter): string {
  const p = new URLSearchParams();
  if (f.q) p.set("q", f.q);
  for (const t of f.tags) p.append("tag", t);
  if (f.binge) p.set("binge", bingeParam(f.binge));
  if (f.genres.length > 0) p.set("genre", f.genres.join(","));
  if (f.liked) p.set("liked", "1");
  if (f.rating !== null) p.set("rating", String(f.rating));
  return p.toString();
}

export function isFilterActive(f: HistoryFilter): boolean {
  return f.q !== "" || f.tags.length > 0 || f.binge !== null || f.genres.length > 0 || f.rating !== null || f.liked;
}

/** For matching: lowercase, accents dropped, whitespace collapsed. */
export function normalizeText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** The search's words: every one must appear somewhere in what a log is matched against. */
export function queryTokens(q: string): string[] {
  return [...new Set(normalizeText(q).split(" ").filter(Boolean))];
}

/** Whether a binge level (0-4) passes the binge filter (any of its levels). */
export function bingeMatches(
  level: number,
  binge: BingeFilter | null
): boolean {
  if (binge === null) return true;
  return (binge as readonly number[]).includes(level);
}

/** "Binged" (every level), "Smoldering", "Smoldering, Kindling"…: the filter in words. */
export function bingeFilterLabel(b: BingeFilter): string {
  if (isAllBinge(b)) return "Binged";
  return b.map((l) => BINGE_STAGES[l - 1][0].toUpperCase() + BINGE_STAGES[l - 1].slice(1)).join(", ");
}
