/**
 * Trakt export parsing: watched history -> play events -> per-show groups, plus
 * the watchlist mapping. Pure and erasable-syntax-only (shared by the CLI and the
 * web API route).
 *
 * TV only, unconditionally (src/lib/mediaType.ts): a Trakt export mixes movies
 * and episodes, and the movies leave here, counted in `moviesSkipped`, before
 * anything looks them up or writes them.
 *
 * The `log` callback carries the CLI's exact progress lines so they stay next to
 * the logic that produces them; the web route passes a no-op.
 */
import type { Source } from "./source.ts";
import { readJson } from "./source.ts";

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

// One TV play (an episode, or a show without one).
export interface PlayEvent {
  workTmdbId: number; // the SHOW's tmdb id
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

/**
 * A Trakt history event as a TV play; a movie play as { movie: its tmdb id }
 * (counted, never imported); null without a tmdb id.
 */
export function normalizeEvent(
  e: TraktHistoryEvent,
): PlayEvent | { movie: number; watchedAt: string } | null {
  if (e.type === "movie") {
    const tmdb = e.movie?.ids.tmdb;
    return tmdb ? { movie: tmdb, watchedAt: traktWatchedAt(e.watched_at) } : null;
  }
  const showTmdb = e.show?.ids.tmdb;
  if (!showTmdb) return null;
  return {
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

// One show: its plays' episodes, or a watchlist entry (no episodes).
export interface WorkGroup {
  key: string;
  tmdbId: number;
  imdbId?: string;
  title: string;
  episodes: Map<string, WatchedEpisode>; // key `${s}-${e}`
}

/** A show's key in the plan (subjects, existing items): "tv:<tmdbId>". */
export function workKey(tmdbId: number | string): string {
  return `tv:${tmdbId}`;
}

export function groupWorks(events: PlayEvent[]): WorkGroup[] {
  const map = new Map<string, WorkGroup>();
  for (const ev of events) {
    const key = workKey(ev.workTmdbId);
    let g = map.get(key);
    if (!g) {
      g = {
        key,
        tmdbId: ev.workTmdbId,
        title: ev.workTitle,
        episodes: new Map(),
      };
      map.set(key, g);
    }
    if (!g.title && ev.workTitle) g.title = ev.workTitle;
    if (ev.season !== undefined && ev.episode !== undefined) {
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

// rewatch: same show+season+episode seen earlier in the ascending stream.
export function computeRewatchFlags(events: PlayEvent[]): boolean[] {
  const seen = new Set<string>();
  const flags: boolean[] = [];
  for (const ev of events) {
    const idKey = `e:${ev.workTmdbId}:${ev.season}:${ev.episode}`;
    flags.push(seen.has(idKey));
    seen.add(idKey);
  }
  return flags;
}

// ---------------------------------------------------------------------------
// Watchlist (lists-watchlist.json): mixed movies/shows the user means to watch;
// only the shows are kept.
// ---------------------------------------------------------------------------

interface TraktListEntry {
  type: "movie" | "show";
  movie?: { ids: TraktIds; title?: string };
  show?: { ids: TraktIds; title?: string };
  listed_at?: string;
}

// A show on the Trakt watchlist.
export interface WatchlistEntry {
  tmdbId: number;
  imdbId?: string;
  title: string;
  listedAt: string;
}

/** The watchlist's shows, and how many (distinct) movies it left out. */
export function parseWatchlist(
  source: Source,
  entries: string[],
): { shows: WatchlistEntry[]; movies: number } {
  const file = entries.find((e) => /(^|\/)lists-watchlist\.json$/.test(e));
  if (!file) return { shows: [], movies: 0 };
  let raw: TraktListEntry[];
  try {
    raw = readJson<TraktListEntry[]>(source, file);
  } catch {
    return { shows: [], movies: 0 };
  }
  const shows: WatchlistEntry[] = [];
  const seen = new Set<number>();
  const movies = new Set<number>();
  for (const e of raw) {
    if (e.type === "movie") {
      const tmdb = e.movie?.ids.tmdb;
      if (tmdb) movies.add(tmdb);
      continue;
    }
    const tmdb = e.show?.ids.tmdb;
    if (!tmdb || seen.has(tmdb)) continue;
    seen.add(tmdb);
    shows.push({
      tmdbId: tmdb,
      imdbId: e.show?.ids.imdb,
      title: e.show?.title ?? "",
      listedAt: e.listed_at ?? new Date().toISOString(),
    });
  }
  return { shows, movies: movies.size };
}

// A watchlist entry reuses the listItem builder via a WorkGroup with no episodes.
export function watchlistGroup(entry: WatchlistEntry): WorkGroup {
  return {
    key: workKey(entry.tmdbId),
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
}

/** What the (TV-only) parse left out of the export. */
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
  // Movie plays leave the plan here, before anything looks them up or writes
  // them; they are only counted (after --since, like the plays that stay).
  // Leaving them out changes no TV play's idempotency key (watchKeys number
  // undated plays per show and episode) or rewatch flag (keyed per episode).
  let moviePlays: { movie: number; watchedAt: string }[] = [];
  for (const e of raw) {
    const n = normalizeEvent(e);
    if (!n) skippedNoTmdb++;
    else if ("movie" in n) moviePlays.push(n);
    else events.push(n);
  }
  // Oldest first; undated plays ("") sort first, as the earliest — so a dated
  // play of the same thing is the rewatch.
  events.sort((a, b) => a.watchedAt.localeCompare(b.watchedAt));

  if (opts.since) {
    // Undated plays can't be placed after a date, so --since leaves them out.
    const before = events.length;
    events = events.filter((e) => e.watchedAt >= opts.since!);
    moviePlays = moviePlays.filter((e) => e.watchedAt >= opts.since!);
    log(`--since ${opts.since}: ${before} -> ${events.length} events`);
  }
  const moviesSkipped: MoviesSkipped = {
    plays: moviePlays.length,
    titles: new Set(moviePlays.map((m) => m.movie)).size,
    watchlist: 0,
  };
  if (moviesSkipped.plays > 0)
    log(`Leaving out ${moviesSkipped.plays} movie plays (${moviesSkipped.titles} movies): tvlog is TV only.`);
  if (opts.limit !== undefined && Number.isFinite(opts.limit)) {
    events = events.slice(0, opts.limit);
    log(`--limit ${opts.limit}: ${events.length} events`);
  }

  const rewatchFlags = computeRewatchFlags(events);
  const works = groupWorks(events);
  log(
    `Parsed ${events.length} events (${skippedNoTmdb} skipped, no tmdb id); ${works.length} distinct works.`,
  );

  const watchlist = parseWatchlist(source, entries);
  let watchlistEntries = watchlist.shows;
  moviesSkipped.watchlist = watchlist.movies;
  log(`Parsed ${watchlistEntries.length} watchlist shows.`);
  if (moviesSkipped.watchlist > 0)
    log(`Leaving out ${moviesSkipped.watchlist} movie watchlist items.`);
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
  const aggShows = countJson(source, entries, /watched-shows.*\.json$/);
  log(
    `\nCross-check vs Trakt aggregates:\n` +
      `  shows: ${works.length} imported vs ${aggShows} in watched-shows`,
  );
}
