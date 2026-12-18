/**
 * The export as a durable import job keeps it (./jobStore.ts): only what the
 * import writes, already TV only (parse.ts left the movies out). The per-show
 * groups and rewatch flags are derived from the plays again on resume, the
 * same way parseExport derives them, so they are not stored.
 *
 * Erasable TS, relative imports only (scripts load it under strip-types).
 */
import type { MoviesSkipped, ParsedExport, PlayEvent, RatingEntry, RatingsSkipped, TraktCustomList, WatchlistEntry } from "./parse.ts";
import { computeRewatchFlags, groupWorks } from "./parse.ts";

export interface StoredExport {
  v: 1;
  events: PlayEvent[];
  watchlistEntries: WatchlistEntry[];
  customLists: TraktCustomList[];
  skippedNoTmdb: number;
  historyFileCount: number;
  moviesSkipped: MoviesSkipped;
  // Show and season ratings (subject + 1-10 + the show's title). Optional:
  // a job stored by a build from before ratings has none, and still loads.
  ratings?: RatingEntry[];
  ratingsSkipped?: RatingsSkipped;
}

export function toStoredExport(p: ParsedExport): StoredExport {
  return {
    v: 1,
    events: p.events.map((e) => {
      const out: PlayEvent = { workTmdbId: e.workTmdbId, workTitle: e.workTitle, watchedAt: e.watchedAt };
      if (e.season !== undefined) out.season = e.season;
      if (e.episode !== undefined) out.episode = e.episode;
      if (e.episodeTmdbId !== undefined) out.episodeTmdbId = e.episodeTmdbId;
      return out;
    }),
    watchlistEntries: p.watchlistEntries,
    customLists: p.customLists,
    skippedNoTmdb: p.skippedNoTmdb,
    historyFileCount: p.historyFileCount,
    moviesSkipped: { ...p.moviesSkipped },
    ratings: (p.ratings ?? []).map((r) => ({ tmdbId: r.tmdbId, season: r.season, rating: r.rating, title: r.title })),
    ratingsSkipped: { ...(p.ratingsSkipped ?? { episodes: 0, movies: 0, noTmdb: 0, invalid: 0 }) },
  };
}

function isRatingEntry(x: unknown): x is RatingEntry {
  if (!isObj(x)) return false;
  return (
    typeof x.tmdbId === "number" && Number.isInteger(x.tmdbId) && x.tmdbId > 0 &&
    (x.season === null || (typeof x.season === "number" && Number.isInteger(x.season) && x.season >= 0)) &&
    typeof x.rating === "number" && Number.isInteger(x.rating) && x.rating >= 1 && x.rating <= 10 &&
    typeof x.title === "string"
  );
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

/** The stored export as the importer takes it, or null when it isn't one. */
export function fromStoredExport(x: unknown): ParsedExport | null {
  if (!isObj(x) || x.v !== 1 || !Array.isArray(x.events)) return null;
  const events = x.events as PlayEvent[];
  if (!events.every((e) => isObj(e) && typeof e.workTmdbId === "number" && typeof e.watchedAt === "string")) {
    return null;
  }
  const watchlistEntries = Array.isArray(x.watchlistEntries) ? (x.watchlistEntries as WatchlistEntry[]) : [];
  const customLists = Array.isArray(x.customLists) ? (x.customLists as TraktCustomList[]) : [];
  const ms = isObj(x.moviesSkipped) ? x.moviesSkipped : {};
  const rs = isObj(x.ratingsSkipped) ? x.ratingsSkipped : {};
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    events,
    rewatchFlags: computeRewatchFlags(events),
    works: groupWorks(events),
    watchlistEntries,
    customLists,
    skippedNoTmdb: n(x.skippedNoTmdb),
    historyFileCount: n(x.historyFileCount),
    moviesSkipped: { plays: n(ms.plays), titles: n(ms.titles), watchlist: n(ms.watchlist), lists: n(ms.lists) },
    // None in a job stored before ratings were imported.
    ratings: Array.isArray(x.ratings) ? x.ratings.filter(isRatingEntry) : [],
    ratingsSkipped: { episodes: n(rs.episodes), movies: n(rs.movies), noTmdb: n(rs.noTmdb), invalid: n(rs.invalid) },
  };
}
