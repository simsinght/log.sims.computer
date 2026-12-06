/**
 * Trakt export parsing: watched history -> play events -> per-work groups, plus
 * the watchlist mapping. Pure and erasable-syntax-only (shared by the CLI and the
 * web API route).
 *
 * The `log` callback carries the CLI's exact progress lines so they stay next to
 * the logic that produces them; the web route passes a no-op.
 */
import type { Source } from "./source.ts";
import { readJson } from "./source.ts";

export type MediaType = "movie" | "tv";
export type Logger = (msg: string) => void;
const noop: Logger = () => {};

// ---------------------------------------------------------------------------
// Trakt event shapes + normalization
// ---------------------------------------------------------------------------

interface TraktIds {
  tmdb?: number;
  imdb?: string;
}
interface TraktHistoryEvent {
  // Normally an ISO instant. Treated as unknown (see traktWatchedAt): absent,
  // null, unparseable, or a placeholder before 1971 (the Unix epoch, year
  // 0000/0001 — what "unknown date" plays come out as in the wild).
  watched_at?: string | null;
  action?: string;
  type: "movie" | "episode";
  movie?: { ids: TraktIds; title?: string };
  show?: { ids: TraktIds; title?: string; aired_episodes?: number };
  episode?: { ids: TraktIds; season?: number; number?: number; title?: string };
}

export interface PlayEvent {
  mediaType: MediaType;
  workTmdbId: number; // movie tmdb id, or SHOW tmdb id for episodes
  workImdbId?: string;
  workTitle: string;
  // "" when the play has no usable date: imported as an undated log (no
  // watchedAt field).
  watchedAt: string;
  season?: number;
  episode?: number;
  episodeTmdbId?: string;
}

// Before this, a Trakt watched_at is a placeholder rather than a real play:
// the Unix epoch (1970-01-01T00:00:00Z, how an "unknown date" play tends to
// come back) or a year-0/1 default. Nobody logged a real watch in 1970.
const EARLIEST_REAL_PLAY = Date.UTC(1971, 0, 1);

/**
 * A Trakt play's watched_at as the log's watchedAt: the string unchanged when
 * it is a real instant (kept byte-for-byte, so a re-import's idempotency key
 * matches what an earlier import wrote), else "" (date unknown).
 */
export function traktWatchedAt(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "";
  const t = Date.parse(raw);
  if (Number.isNaN(t) || t < EARLIEST_REAL_PLAY) return "";
  return raw;
}

export function normalizeEvent(e: TraktHistoryEvent): PlayEvent | null {
  if (e.type === "movie") {
    const tmdb = e.movie?.ids.tmdb;
    if (!tmdb) return null;
    return {
      mediaType: "movie",
      workTmdbId: tmdb,
      workImdbId: e.movie?.ids.imdb,
      workTitle: e.movie?.title ?? "",
      watchedAt: traktWatchedAt(e.watched_at),
    };
  }
  const showTmdb = e.show?.ids.tmdb;
  if (!showTmdb) return null;
  return {
    mediaType: "tv",
    workTmdbId: showTmdb,
    workTitle: e.show?.title ?? "",
    watchedAt: traktWatchedAt(e.watched_at),
    season: e.episode?.season,
    episode: e.episode?.number,
    episodeTmdbId:
      typeof e.episode?.ids.tmdb === "number"
        ? String(e.episode.ids.tmdb)
        : undefined,
  };
}

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

export interface WatchedEpisode {
  seasonNumber: number;
  episodeNumber: number;
  tmdbId?: string;
}

export interface WorkGroup {
  key: string;
  mediaType: MediaType;
  tmdbId: number;
  imdbId?: string;
  title: string;
  episodes: Map<string, WatchedEpisode>; // key `${s}-${e}`
}

export function groupWorks(events: PlayEvent[]): WorkGroup[] {
  const map = new Map<string, WorkGroup>();
  for (const ev of events) {
    const key = `${ev.mediaType}:${ev.workTmdbId}`;
    let g = map.get(key);
    if (!g) {
      g = {
        key,
        mediaType: ev.mediaType,
        tmdbId: ev.workTmdbId,
        imdbId: ev.workImdbId,
        title: ev.workTitle,
        episodes: new Map(),
      };
      map.set(key, g);
    }
    if (!g.imdbId && ev.workImdbId) g.imdbId = ev.workImdbId;
    if (!g.title && ev.workTitle) g.title = ev.workTitle;
    if (
      ev.mediaType === "tv" &&
      ev.season !== undefined &&
      ev.episode !== undefined
    ) {
      const epKey = `${ev.season}-${ev.episode}`;
      if (!g.episodes.has(epKey)) {
        g.episodes.set(epKey, {
          seasonNumber: ev.season,
          episodeNumber: ev.episode,
          tmdbId: ev.episodeTmdbId,
        });
      }
    }
  }
  return [...map.values()];
}

// rewatch: same specific thing (movie, or show+season+episode) seen earlier in
// the ascending stream.
export function computeRewatchFlags(events: PlayEvent[]): boolean[] {
  const seen = new Set<string>();
  const flags: boolean[] = [];
  for (const ev of events) {
    const idKey =
      ev.mediaType === "movie"
        ? `m:${ev.workTmdbId}`
        : `e:${ev.workTmdbId}:${ev.season}:${ev.episode}`;
    flags.push(seen.has(idKey));
    seen.add(idKey);
  }
  return flags;
}

// ---------------------------------------------------------------------------
// Watchlist (lists-watchlist.json): mixed movies/shows the user means to watch
// ---------------------------------------------------------------------------

interface TraktListEntry {
  type: "movie" | "show";
  movie?: { ids: TraktIds; title?: string };
  show?: { ids: TraktIds; title?: string };
  listed_at?: string;
}

export interface WatchlistEntry {
  mediaType: MediaType;
  tmdbId: number;
  imdbId?: string;
  title: string;
  listedAt: string;
}

function normalizeWatchlistEntry(e: TraktListEntry): WatchlistEntry | null {
  const node = e.type === "movie" ? e.movie : e.show;
  const tmdb = node?.ids.tmdb;
  if (!tmdb) return null;
  return {
    mediaType: e.type === "movie" ? "movie" : "tv",
    tmdbId: tmdb,
    imdbId: node?.ids.imdb,
    title: node?.title ?? "",
    listedAt: e.listed_at ?? new Date().toISOString(),
  };
}

export function parseWatchlist(
  source: Source,
  entries: string[],
): WatchlistEntry[] {
  const file = entries.find((e) => /(^|\/)lists-watchlist\.json$/.test(e));
  if (!file) return [];
  let raw: TraktListEntry[];
  try {
    raw = readJson<TraktListEntry[]>(source, file);
  } catch {
    return [];
  }
  const out: WatchlistEntry[] = [];
  const seen = new Set<string>();
  for (const e of raw) {
    const n = normalizeWatchlistEntry(e);
    if (!n) continue;
    const key = `${n.mediaType}:${n.tmdbId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out;
}

// A watchlist entry reuses the listItem builder via a WorkGroup with no episodes.
export function watchlistGroup(entry: WatchlistEntry): WorkGroup {
  return {
    key: `${entry.mediaType}:${entry.tmdbId}`,
    mediaType: entry.mediaType,
    tmdbId: entry.tmdbId,
    imdbId: entry.imdbId,
    title: entry.title,
    episodes: new Map(),
  };
}

// ---------------------------------------------------------------------------
// Full parse pipeline
// ---------------------------------------------------------------------------

export interface ParseOptions {
  since?: string;
  limit?: number;
  log?: Logger;
  // Import movies too (movie plays, movie shelf items, movie watchlist
  // entries). Off by default: tvlog is a TV diary, and a movie import fills
  // the account's public repo with records the app never shows.
  movies?: boolean;
}

/** What a TV-only parse left out of the export (all 0 with `movies` on). */
export interface MoviesSkipped {
  plays: number;
  // Distinct movies among those plays.
  titles: number;
  watchlist: number;
}

export interface ParsedExport {
  events: PlayEvent[];
  rewatchFlags: boolean[];
  works: WorkGroup[];
  watchlistEntries: WatchlistEntry[];
  skippedNoTmdb: number;
  historyFileCount: number;
  includesMovies: boolean;
  moviesSkipped: MoviesSkipped;
}

export function findHistoryFiles(entries: string[]): string[] {
  return entries
    .filter((e) => /(^|\/)watched-history-\d+\.json$/.test(e))
    .sort();
}

export function parseExport(
  source: Source,
  entries: string[],
  opts: ParseOptions = {},
): ParsedExport {
  const log = opts.log ?? noop;

  const historyFiles = findHistoryFiles(entries);
  if (historyFiles.length === 0)
    throw new Error("No watched-history-*.json files found in input");

  log(`Reading ${historyFiles.length} watched-history file(s)...`);
  const raw: TraktHistoryEvent[] = [];
  for (const f of historyFiles)
    raw.push(...readJson<TraktHistoryEvent[]>(source, f));

  let skippedNoTmdb = 0;
  let events: PlayEvent[] = [];
  for (const e of raw) {
    const n = normalizeEvent(e);
    if (!n) skippedNoTmdb++;
    else events.push(n);
  }
  // Oldest first; undated plays ("") sort first, as the earliest — so a dated
  // play of the same thing is the rewatch.
  events.sort((a, b) => a.watchedAt.localeCompare(b.watchedAt));

  if (opts.since) {
    // Undated plays can't be placed after a date, so --since leaves them out.
    const before = events.length;
    events = events.filter((e) => e.watchedAt >= opts.since!);
    log(`--since ${opts.since}: ${before} -> ${events.length} events`);
  }
  // TV-only unless asked: movie plays leave the plan here, before anything
  // counts, looks up or writes them. Dropping them changes no TV play's
  // idempotency key (watchKeys number undated plays per thing) or rewatch
  // flag (keyed per episode).
  const includesMovies = opts.movies === true;
  const moviesSkipped: MoviesSkipped = { plays: 0, titles: 0, watchlist: 0 };
  if (!includesMovies) {
    const movieIds = new Set<number>();
    events = events.filter((e) => {
      if (e.mediaType !== "movie") return true;
      moviesSkipped.plays++;
      movieIds.add(e.workTmdbId);
      return false;
    });
    moviesSkipped.titles = movieIds.size;
    if (moviesSkipped.plays > 0)
      log(`Leaving out ${moviesSkipped.plays} movie plays (${moviesSkipped.titles} movies); --movies includes them.`);
  }
  if (opts.limit !== undefined && Number.isFinite(opts.limit)) {
    events = events.slice(0, opts.limit);
    log(`--limit ${opts.limit}: ${events.length} events`);
  }

  const rewatchFlags = computeRewatchFlags(events);
  const works = groupWorks(events);
  log(
    `Parsed ${events.length} events (${skippedNoTmdb} skipped, no tmdb id); ${works.length} distinct works.`,
  );

  let watchlistEntries = parseWatchlist(source, entries);
  log(`Parsed ${watchlistEntries.length} watchlist items.`);
  if (!includesMovies) {
    const before = watchlistEntries.length;
    watchlistEntries = watchlistEntries.filter((e) => e.mediaType !== "movie");
    moviesSkipped.watchlist = before - watchlistEntries.length;
    if (moviesSkipped.watchlist > 0)
      log(`Leaving out ${moviesSkipped.watchlist} movie watchlist items.`);
  }
  // Apply --limit up front (deterministic first-N) so a re-run considers the
  // same items and skips them — slicing after the tracked-filter would instead
  // pull in the next unimported batch each run.
  if (opts.limit !== undefined && Number.isFinite(opts.limit)) {
    watchlistEntries = watchlistEntries.slice(0, opts.limit);
    log(`--limit ${opts.limit}: ${watchlistEntries.length} watchlist items`);
  }

  return {
    events,
    rewatchFlags,
    works,
    watchlistEntries,
    skippedNoTmdb,
    historyFileCount: historyFiles.length,
    includesMovies,
    moviesSkipped,
  };
}

// ---------------------------------------------------------------------------
// Reporting (counts only; side sections are out of scope for import)
// ---------------------------------------------------------------------------

function countJson(source: Source, entries: string[], pattern: RegExp): number {
  let total = 0;
  for (const e of entries) {
    if (!pattern.test(e)) continue;
    try {
      const parsed = JSON.parse(source.read(e));
      if (Array.isArray(parsed)) total += parsed.length;
      else if (parsed && Array.isArray(parsed.items)) total += parsed.items.length;
    } catch {
      /* ignore */
    }
  }
  return total;
}

export function reportSideChannels(
  source: Source,
  entries: string[],
  log: Logger,
): void {
  const ratings =
    countJson(source, entries, /ratings-movies.*\.json$/) +
    countJson(source, entries, /ratings-shows.*\.json$/) +
    countJson(source, entries, /ratings-seasons.*\.json$/) +
    countJson(source, entries, /ratings-episodes.*\.json$/);
  const favorites = countJson(source, entries, /lists-favorites\.json$/);
  const customLists = entries.filter((e) =>
    /lists-list-.*\.json$/.test(e),
  ).length;
  log(
    `\nOther sections (import deferred, out of scope for this slice):\n` +
      `  ratings: ${ratings}   favorites: ${favorites}   custom lists: ${customLists}`,
  );
}

export function crossCheck(
  source: Source,
  entries: string[],
  works: WorkGroup[],
  log: Logger,
): void {
  const aggMovies = countJson(source, entries, /watched-movies.*\.json$/);
  const aggShows = countJson(source, entries, /watched-shows.*\.json$/);
  const importedMovies = works.filter((w) => w.mediaType === "movie").length;
  const importedShows = works.filter((w) => w.mediaType === "tv").length;
  log(
    `\nCross-check vs Trakt aggregates:\n` +
      `  movies: ${importedMovies} works imported vs ${aggMovies} in watched-movies\n` +
      `  shows:  ${importedShows} works imported vs ${aggShows} in watched-shows`,
  );
}
