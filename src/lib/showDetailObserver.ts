/**
 * Told about every show detail src/lib/tmdb.ts derives from a TMDB response
 * (network or its disk tier; never a hot-cache hit), so the appview can keep
 * the show's genres for History's genre filter without a request of its own
 * (src/lib/appview/service.ts registers the listener). A type import only: tmdb.ts
 * and the appview both depend on it, not on each other.
 */
import type { ShowGenreInfo } from "./showGenres.ts";

export type ShowDetailSeen = ShowGenreInfo & { tmdbId: number };

let listener: ((d: ShowDetailSeen) => void) | null = null;

/** The appview registers here (one listener; null removes it). */
export function onShowDetail(fn: ((d: ShowDetailSeen) => void) | null): void {
  listener = fn;
}

/** tmdb.ts calls this for each derived show detail; never throws. */
export function sawShowDetail(d: ShowDetailSeen): void {
  try {
    listener?.(d);
  } catch {
    // the genre index is best-effort; a page never fails for it
  }
}
