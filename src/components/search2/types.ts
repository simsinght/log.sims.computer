// Shared shapes for the redesigned search (search-redo). The answer types
// are the server's (src/lib/showSearch.ts), re-exported for client code.
export type { ShowHit, PersonHit, TopHit, ShowSearchAnswer } from "@/lib/showSearch";

/** The viewer's own relation to a show, drawn on its row. */
export type OwnState = "watching" | "watched" | "watchlist";

/** One of the viewer's shows (signed in: the appview's index; the preview: a fixture). */
export interface OwnShow {
  tmdbId: number;
  title: string;
  year: string | null;
  posterPath: string | null;
  state: OwnState;
  /** Half-star steps, 0.5–5, when rated. */
  rating: number | null;
}

/** A show for an empty-state strip (trending). */
export interface ShelfShow {
  tmdbId: number;
  title: string;
  year: string | null;
  posterPath: string | null;
}

/** What a search page gets once per open: the viewer's shows (and, for C, trending). */
export interface SearchContext {
  mine: OwnShow[];
  trending: ShelfShow[];
}

export const POSTER_BASE = "https://image.tmdb.org/t/p/";
export function posterSrc(path: string | null, size: "w92" | "w185" | "w342" = "w185"): string | null {
  return path ? `${POSTER_BASE}${size}${path}` : null;
}
