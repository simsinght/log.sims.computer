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
import { isRatingValue } from "../ratings.ts";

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
// Custom lists: lists-lists.json (each list's name, privacy, ids) and one
// lists-list-<traktId>-<slug>.json per list (its entries). Entries are mixed:
// shows are kept; a season or an episode stands for its show (counted); a
// movie, a person, or anything without a TMDB id is left out (counted).
// ---------------------------------------------------------------------------

interface TraktCustomListEntry {
  type?: string;
  listed_at?: string;
  rank?: number;
  show?: { ids?: TraktIds; title?: string };
  movie?: { ids?: TraktIds; title?: string };
}

interface TraktListMeta {
  name?: string;
  privacy?: string;
  ids?: { trakt?: number; slug?: string };
}

export interface TraktCustomList {
  traktId: string;
  name: string;
  // Trakt's privacy ("private", "friends", "public", ...); "" unknown.
  privacy: string;
  shows: WatchlistEntry[];
  // Entries left out or mapped, by what they were.
  movies: number;
  // Season and episode entries taken as their show.
  mappedToShow: number;
  // People, and entries without a TMDB id.
  other: number;
}

const CUSTOM_LIST_FILE = /(^|\/)lists-list-(\d+)-(.*)\.json$/;

function nameFromSlug(slug: string): string {
  const words = slug.replace(/-+/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Untitled list";
}

/** The export's custom lists, in lists-lists.json order (pure over the source). */
export function parseCustomLists(source: Source, entries: string[]): TraktCustomList[] {
  const meta = new Map<string, TraktListMeta>();
  const order: string[] = [];
  const metaFile = entries.find((e) => /(^|\/)lists-lists\.json$/.test(e));
  if (metaFile) {
    try {
      const raw = readJson<TraktListMeta[]>(source, metaFile);
      if (Array.isArray(raw)) {
        for (const m of raw) {
          const id = m?.ids?.trakt;
          if (typeof id !== "number") continue;
          meta.set(String(id), m);
          order.push(String(id));
        }
      }
    } catch {
      // names fall back to the file's slug
    }
  }

  const files = new Map<string, { file: string; slug: string }>();
  for (const e of entries) {
    const m = CUSTOM_LIST_FILE.exec(e);
    if (m) files.set(m[2], { file: e, slug: m[3] });
  }
  const ids = [...order.filter((id) => files.has(id)), ...[...files.keys()].filter((id) => !meta.has(id)).sort()];

  const out: TraktCustomList[] = [];
  for (const id of ids) {
    const { file, slug } = files.get(id)!;
    let raw: TraktCustomListEntry[];
    try {
      raw = readJson<TraktCustomListEntry[]>(source, file);
    } catch {
      continue;
    }
    if (!Array.isArray(raw)) continue;
    // Trakt's own order (rank), then when listed.
    const sorted = [...raw].sort(
      (a, b) =>
        (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER) ||
        String(a.listed_at ?? "").localeCompare(String(b.listed_at ?? "")),
    );
    const list: TraktCustomList = {
      traktId: id,
      name: meta.get(id)?.name?.trim() || nameFromSlug(slug),
      privacy: meta.get(id)?.privacy ?? "",
      shows: [],
      movies: 0,
      mappedToShow: 0,
      other: 0,
    };
    const seen = new Set<number>();
    for (const e of sorted) {
      if (e?.type === "movie") {
        list.movies++;
        continue;
      }
      const isShow = e?.type === "show";
      const standsForShow = e?.type === "season" || e?.type === "episode";
      const tmdb = e?.show?.ids?.tmdb;
      if (!(isShow || standsForShow) || typeof tmdb !== "number" || tmdb <= 0) {
        list.other++;
        continue;
      }
      if (standsForShow) list.mappedToShow++;
      if (seen.has(tmdb)) continue;
      seen.add(tmdb);
      list.shows.push({
        tmdbId: tmdb,
        imdbId: e.show?.ids?.imdb,
        title: e.show?.title ?? "",
        listedAt: e.listed_at ?? new Date().toISOString(),
      });
    }
    out.push(list);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Ratings: ratings-shows.json, ratings-seasons.json (imported), and
// ratings-episodes.json, ratings-movies.json (counted, never imported).
// A season entry's `season.ids.tmdb` is TMDB's SEASON id, not the show's:
// the subject is always the show's TMDB id plus the season number.
// ---------------------------------------------------------------------------

interface TraktRatingEntry {
  rated_at?: string;
  rating?: unknown;
  type?: string;
  show?: { ids?: TraktIds; title?: string };
  season?: { number?: unknown; ids?: TraktIds };
  episode?: unknown;
  movie?: unknown;
}

/** A show or season rating as the import writes it (src/lib/ratings.ts). */
export interface RatingEntry {
  tmdbId: number;
  // null: the show.
  season: number | null;
  // 1-10.
  rating: number;
  title: string;
}

/** Ratings in the export the import leaves out, by why. */
export interface RatingsSkipped {
  episodes: number;
  movies: number;
  // No usable show TMDB id (or season number).
  noTmdb: number;
  // A rating that isn't an integer 1-10.
  invalid: number;
}

const RATING_FILE = /(^|\/)ratings-(shows|seasons|episodes|movies)(-\d+)?\.json$/;

function ratingKindOf(e: TraktRatingEntry, file: string): "show" | "season" | "episode" | "movie" {
  const t = e.type;
  if (t === "movie" || t === "show" || t === "season" || t === "episode") return t;
  if (e.movie) return "movie";
  if (e.episode) return "episode";
  if (e.season) return "season";
  const m = RATING_FILE.exec(file);
  return m?.[2] === "movies" ? "movie" : m?.[2] === "episodes" ? "episode" : m?.[2] === "seasons" ? "season" : "show";
}

/**
 * The export's show and season ratings (pure over the source), one per
 * subject: when Trakt has a subject twice, the latest rated_at wins.
 */
export function parseRatings(
  source: Source,
  entries: string[],
): { ratings: RatingEntry[]; skipped: RatingsSkipped } {
  const skipped: RatingsSkipped = { episodes: 0, movies: 0, noTmdb: 0, invalid: 0 };
  const bySubject = new Map<string, { entry: RatingEntry; at: string }>();
  const files = entries.filter((e) => RATING_FILE.test(e)).sort();
  for (const file of files) {
    let raw: TraktRatingEntry[];
    try {
      raw = readJson<TraktRatingEntry[]>(source, file);
    } catch {
      continue;
    }
    if (!Array.isArray(raw)) continue;
    for (const e of raw) {
      if (typeof e !== "object" || e === null) continue;
      const kind = ratingKindOf(e, file);
      if (kind === "movie") {
        skipped.movies++;
        continue;
      }
      if (kind === "episode") {
        skipped.episodes++;
        continue;
      }
      const tmdb = e.show?.ids?.tmdb;
      if (typeof tmdb !== "number" || !Number.isInteger(tmdb) || tmdb <= 0) {
        skipped.noTmdb++;
        continue;
      }
      let season: number | null = null;
      if (kind === "season") {
        const n = e.season?.number;
        if (typeof n !== "number" || !Number.isInteger(n) || n < 0) {
          skipped.noTmdb++;
          continue;
        }
        season = n;
      }
      if (!isRatingValue(e.rating)) {
        skipped.invalid++;
        continue;
      }
      const key = season === null ? String(tmdb) : `${tmdb}-s${season}`;
      const at = typeof e.rated_at === "string" ? e.rated_at : "";
      const prev = bySubject.get(key);
      // Same subject twice: the later rating stands (ISO instants compare as text).
      if (prev && prev.at >= at) continue;
      bySubject.set(key, { entry: { tmdbId: tmdb, season, rating: e.rating, title: e.show?.title ?? "" }, at });
    }
  }
  return { ratings: [...bySubject.values()].map((v) => v.entry), skipped };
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
  // Movie entries on the export's custom lists.
  lists: number;
}

export interface ParsedExport {
  events: PlayEvent[];
  rewatchFlags: boolean[];
  works: WorkGroup[];
  watchlistEntries: WatchlistEntry[];
  customLists: TraktCustomList[];
  skippedNoTmdb: number;
  historyFileCount: number;
  moviesSkipped: MoviesSkipped;
  // Show and season ratings (optional: a job stored by an earlier build, and
  // hand-made exports in the checks, have none).
  ratings?: RatingEntry[];
  ratingsSkipped?: RatingsSkipped;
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
    lists: 0,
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

  const customLists = parseCustomLists(source, entries);
  moviesSkipped.lists = customLists.reduce((n, l) => n + l.movies, 0);
  log(
    `Parsed ${customLists.length} custom lists (${customLists.filter((l) => l.shows.length > 0).length} with shows).`,
  );
  if (moviesSkipped.lists > 0) log(`Leaving out ${moviesSkipped.lists} movies on custom lists.`);

  // Ratings are not plays: --since and --limit leave them alone.
  const { ratings, skipped: ratingsSkipped } = parseRatings(source, entries);
  log(
    `Parsed ${ratings.length} show/season ratings (left out: ${ratingsSkipped.episodes} episode, ${ratingsSkipped.movies} movie, ${ratingsSkipped.noTmdb + ratingsSkipped.invalid} unusable).`,
  );

  return {
    events,
    rewatchFlags,
    works,
    watchlistEntries,
    customLists,
    skippedNoTmdb,
    historyFileCount: historyFiles.length,
    moviesSkipped,
    ratings,
    ratingsSkipped,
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
  // Show and season ratings are imported (parseRatings); favorites aren't.
  const favorites = countJson(source, entries, /lists-favorites\.json$/);
  log(`\nOther sections (not imported):\n` + `  favorites: ${favorites}`);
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
