/**
 * History's genre filter: the keys a show carries, from its TMDB detail.
 * Pure, relative imports only (scripts/genre-filter-check.ts loads it under
 * Node's strip-types; the client uses the names and URL rules).
 *
 * A key is TMDB's genre id as text ("16" Animation, "10765" Sci-Fi &
 * Fantasy, …) or one derived key:
 *   "anime"  Animation (16) AND (original language Japanese OR an origin
 *            country of Japan). Not a TMDB genre: TMDB files anime under
 *            Animation with the rest. On TMDB (Dec 2026) Cyberpunk:
 *            Edgerunners is en / JP, PL, US: anime by its country; Attack on
 *            Titan is ja / JP; Arcane (en / US), BoJack (en / US) and Avatar:
 *            The Last Airbender (en / US) are not.
 * Combining: every chosen key narrows (AND): Anime + Sci-Fi & Fantasy is
 * anime that is also sci-fi.
 */

export const ANIMATION_GENRE = 16;
export const ANIME_KEY = "anime";
export const ANIME_NAME = "Anime";

export interface ShowGenreInfo {
  genres: readonly { id: number; name: string }[];
  originalLanguage: string | null;
  originCountry: readonly string[];
}

/** Whether a show is anime by the rule above. */
export function isAnime(s: ShowGenreInfo): boolean {
  return (
    s.genres.some((g) => g.id === ANIMATION_GENRE) &&
    (s.originalLanguage === "ja" || s.originCountry.includes("JP"))
  );
}

/** Every key a show carries: its TMDB genre ids, plus "anime" when it is. */
export function genreKeys(s: ShowGenreInfo): string[] {
  const keys = [...new Set(s.genres.map((g) => String(g.id)))];
  if (isAnime(s)) keys.push(ANIME_KEY);
  return keys;
}

/** Whether `key` is a genre key a URL may name. */
export function isGenreKey(key: string): boolean {
  return key === ANIME_KEY || /^[1-9]\d{0,6}$/.test(key);
}

/** A URL's genres never name more than this many keys. */
export const GENRES_MAX = 10;

/** The genre keys `?genre=` values name (comma-separated, repeatable): valid, distinct, in order. */
export function parseGenres(values: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of values.flatMap((v) => v.split(","))) {
    const k = raw.trim().toLowerCase();
    if (isGenreKey(k) && !out.includes(k)) out.push(k);
    if (out.length >= GENRES_MAX) break;
  }
  return out;
}

/** Whether a show with `keys` passes `chosen` (every chosen key: AND). */
export function genresMatch(keys: ReadonlySet<string> | readonly string[], chosen: readonly string[]): boolean {
  const has = keys instanceof Set ? (k: string) => keys.has(k) : (k: string) => (keys as readonly string[]).includes(k);
  return chosen.every(has);
}

// TMDB's TV genres (its /genre/tv/list; stable ids), for naming a key without
// a lookup (the active-filter line); the index's genre_names wins when known.
export const TV_GENRE_NAMES: Readonly<Record<string, string>> = {
  "10759": "Action & Adventure",
  "16": "Animation",
  "35": "Comedy",
  "80": "Crime",
  "99": "Documentary",
  "18": "Drama",
  "10751": "Family",
  "10762": "Kids",
  "9648": "Mystery",
  "10763": "News",
  "10764": "Reality",
  "10765": "Sci-Fi & Fantasy",
  "10766": "Soap",
  "10767": "Talk",
  "10768": "War & Politics",
  "37": "Western",
  [ANIME_KEY]: ANIME_NAME,
};

/** A genre key's name: `known` (from the index), else TMDB's list, else the key. */
export function genreName(key: string, known?: ReadonlyMap<string, string>): string {
  return known?.get(key) ?? TV_GENRE_NAMES[key] ?? key;
}
