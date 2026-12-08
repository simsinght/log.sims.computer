/**
 * The search's Cast & crew scope, the pure part: TMDB `/search/person`
 * results to rows (src/lib/tmdb.ts searchPeople fetches them). Adult entries
 * are dropped and people with a TV title among their "known for" come first
 * (TMDB's popularity order otherwise kept). tvlog is TV-only, so the row's
 * line names TV titles only, else the person's department.
 *
 * No imports: scripts/search-scopes-check.ts loads it under Node.
 */

export interface TmdbPersonSearchResult {
  tmdbId: number;
  name: string;
  profileUrl: string | null;
  // TV titles TMDB lists the person as known for (at most three), else [].
  knownForTv: string[];
  // TMDB's department ("Acting", "Directing", ...): the line when no TV title is known.
  department: string | null;
}

interface Raw {
  id?: unknown;
  name?: unknown;
  adult?: unknown;
  profile_path?: unknown;
  known_for_department?: unknown;
  known_for?: unknown;
}

// Profile photos are 2:3; w185 for a 40px circle on a 3x phone.
const PROFILE_BASE = "https://image.tmdb.org/t/p/w185";

export function derivePersonSearch(raw: unknown[]): TmdbPersonSearchResult[] {
  const tv: TmdbPersonSearchResult[] = [];
  const rest: TmdbPersonSearchResult[] = [];
  for (const r of raw as Raw[]) {
    if (!r || typeof r !== "object") continue;
    if (typeof r.id !== "number" || !Number.isInteger(r.id) || r.id <= 0) continue;
    if (typeof r.name !== "string" || !r.name.trim() || r.adult === true) continue;
    const knownFor = Array.isArray(r.known_for) ? (r.known_for as { media_type?: unknown; name?: unknown }[]) : [];
    const knownForTv = knownFor
      .filter((k) => k?.media_type === "tv" && typeof k.name === "string" && k.name.trim() !== "")
      .map((k) => (k.name as string).trim())
      .slice(0, 3);
    const path = typeof r.profile_path === "string" && /^\/[\w.-]+$/.test(r.profile_path) ? r.profile_path : null;
    const row: TmdbPersonSearchResult = {
      tmdbId: r.id,
      name: r.name.trim(),
      profileUrl: path ? `${PROFILE_BASE}${path}` : null,
      knownForTv,
      department: typeof r.known_for_department === "string" && r.known_for_department ? r.known_for_department : null,
    };
    (knownForTv.length > 0 ? tv : rest).push(row);
  }
  return [...tv, ...rest];
}
