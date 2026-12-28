// Shared shapes for the search page. The answer is the server's
// (src/lib/showSearch.ts, plus the viewer's members from /api/search).
import type { ShowSearchAnswer as ShowsAnswer } from "@/lib/showSearch";
import type { MemberResult } from "@/lib/members";
export type { ShowHit, PersonHit } from "@/lib/showSearch";
export type { MemberResult } from "@/lib/members";

export interface SearchAnswer extends ShowsAnswer {
  members: MemberResult[];
}

/** The viewer's own relation to a show, drawn on its row. */
export type OwnState = "watching" | "watched" | "watchlist";

/** The viewer's relation to one show (GET /api/search/mine). */
export interface OwnShow {
  tmdbId: number;
  state: OwnState;
  /** Stars 1-10 (half-star steps), when rated. */
  rating: number | null;
}

/** What the search page gets once per open. */
export interface SearchContext {
  mine: OwnShow[];
}

export const POSTER_BASE = "https://image.tmdb.org/t/p/";
export function posterSrc(path: string | null, size: "w92" | "w185" | "w342" = "w185"): string | null {
  return path ? `${POSTER_BASE}${size}${path}` : null;
}
