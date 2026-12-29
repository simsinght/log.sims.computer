import path from "node:path";
import { dataDir } from "@/lib/durableStore";
import { createTmdbCache, hotSet, TmdbNotCached, type Hot, type TmdbCache } from "@/lib/tmdbCache/cache";
import { parseWikidataId } from "@/lib/showLinks";
import { openOrRecreateCacheStore } from "@/lib/tmdbCache/store";
import { SLOW_DOWN_MESSAGE, takeGuestLookup } from "@/lib/tiers/server";
import { addMsSince, count, tmdbKind, msStart } from "@/lib/metrics/counters";
import {
  deriveRecommendations,
  deriveTrendingTv,
  type RecommendedShow,
  type TrendingShow,
} from "@/lib/discover";
import { derivePersonSearch, type TmdbPersonSearchResult } from "@/lib/personSearch";
import { singleton } from "@/lib/singleton";
import { inRoot } from "@/lib/rootContext";
import { tmdbApiBaseOverride, tmdbApiKey, tmdbDiskCacheOff, tmdbLogRequests } from "@/lib/config";
import { sawShowDetail } from "@/lib/showDetailObserver";

export type { TmdbPersonSearchResult };

const TMDB_BASE_URL = "https://api.themoviedb.org/3";
const TMDB_IMAGE_BASE_URL = "https://image.tmdb.org/t/p";

/**
 * TMDB image sizes as this app uses them (from GET /configuration; measured on
 * real images):
 * - posters: 2:3 (w92 · w154 · w185 · w342 · w500 · w780 · original)
 * - backdrops: 16:9 (w300 · w780 · w1280 · original)
 * - episode stills: 16:9, the same frame as backdrops. Configuration lists only
 *   w92 · w185 · w300 · original for stills, and an original can be a 4K frame
 *   (~1.5 MB), but the image server also renders stills at the backdrop sizes
 *   w780/w1280 — those are what cards and the episode header ask for.
 * - profile photos: 2:3 (w45 · w185 · h632 · original)
 */
export function tmdbImageUrl(
  path: string | null | undefined,
  size: string,
): string | null {
  return path ? `${TMDB_IMAGE_BASE_URL}/${size}${path}` : null;
}

export type MediaType = "movie" | "tv";
export type SearchType = MediaType | "all";

export interface TmdbSearchResult {
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  year: string | null;
  posterPath: string | null;
  overview: string;
}

export class TmdbError extends Error {
  constructor(
    message: string,
    readonly status: number,
    // TMDB's own HTTP status when it answered (404: not found), undefined for
    // a network error or timeout. Decides whether a cached copy may stand in.
    readonly upstream?: number,
  ) {
    super(message);
    this.name = "TmdbError";
  }
}

interface TmdbRawResult {
  id: number;
  media_type?: string;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  overview?: string;
  // /search/tv extras, read only by searchTvRich (src/lib/showSearch.ts).
  original_name?: string;
  origin_country?: string[];
  original_language?: string;
  genre_ids?: number[];
  vote_count?: number;
  popularity?: number;
}

function yearFromDate(date?: string): string | null {
  if (!date) return null;
  const year = date.slice(0, 4);
  return /^\d{4}$/.test(year) ? year : null;
}

function normalize(
  raw: TmdbRawResult,
  mediaType: MediaType,
): TmdbSearchResult {
  return {
    tmdbId: raw.id,
    mediaType,
    title: (mediaType === "movie" ? raw.title : raw.name) ?? "",
    year: yearFromDate(
      mediaType === "movie" ? raw.release_date : raw.first_air_date,
    ),
    posterPath: raw.poster_path ?? null,
    overview: raw.overview ?? "",
  };
}

/**
 * The guest lookup limit (src/lib/tiers): a guest's request that would reach
 * TMDB spends a token; with none left it fails with a 429 TmdbError carrying
 * SLOW_DOWN_MESSAGE. Cache hits, friends and background refreshes are free.
 */
async function admitLookup(): Promise<void> {
  if (!(await takeGuestLookup())) {
    count("tmdb.guestRefused");
    throw new TmdbError(SLOW_DOWN_MESSAGE, 429);
  }
}

/** Resource metrics (src/lib/metrics): one upstream TMDB call, by kind. */
async function countedUpstream<T>(path: string, call: () => Promise<T>): Promise<T> {
  count(`tmdb.upstream.${tmdbKind(path)}`);
  const started = msStart();
  try {
    return await call();
  } catch (err) {
    count("tmdb.upstreamFailures");
    throw err;
  } finally {
    addMsSince("tmdb.upstreamMs", started);
  }
}

/** A guest who ran out of TMDB lookups (pages show the calm "slow down" state). */
export function isSlowDown(err: unknown): boolean {
  return err instanceof TmdbError && err.status === 429;
}

function apiKey(): string | undefined {
  return tmdbApiKey();
}

export function isConfigured(): boolean {
  return Boolean(apiKey());
}

// Dev aid: with TMDB_LOG_REQUESTS=1, every outbound TMDB API call is logged
// (path only — never the query string, which carries the key). This is how
// the per-surface TMDB counts in docs/access-patterns.md are measured.
function logRequest(path: string): void {
  if (tmdbLogRequests()) console.log(`[tmdb] GET ${path}`);
}

// Ops/testing override for the API origin (e.g. an unroutable host to rehearse
// a TMDB outage). Unset in production.
function apiBase(): string {
  return tmdbApiBaseOverride() ?? TMDB_BASE_URL;
}

/**
 * One outbound TMDB API request: adds the key, logs the path (with
 * TMDB_LOG_REQUESTS=1), times out. The only place the key meets a URL for the
 * cached calls; the cache sees paths only.
 */
// A search the user is waiting on; the other reads pass their own timeout.
const SEARCH_TIMEOUT_MS = 8_000;

async function fetchTmdbJson(path: string, timeoutMs: number): Promise<unknown> {
  const key = apiKey();
  if (!key) throw new TmdbError("TMDB_API_KEY not configured", 503);

  const url = new URL(`${apiBase()}${path}`);
  url.searchParams.set("api_key", key);
  logRequest(path);

  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    // Not rethrown as-is: an undici error can carry the URL (and the key).
    const timedOut = (err as { name?: string })?.name === "TimeoutError";
    throw new TmdbError(`TMDB request failed (${timedOut ? "timeout" : "network"})`, 503);
  }
  if (!res.ok) {
    throw new TmdbError(`TMDB request failed (${res.status})`, 503, res.status);
  }
  return await res.json();
}

/**
 * The process's TMDB response cache (src/lib/tmdbCache): the disk tier under
 * TVLOG_DATA_DIR when there is one. On globalThis, like the appview: route
 * chunks and dev HMR may each load this module, but there is one file handle.
 */
function tmdbCache(): TmdbCache {
  return singleton("__tvlogTmdbCache", openTmdbCache);
}

function openTmdbCache(): TmdbCache {
  const common = {
    fetchRaw: (p: string, t: number) => countedUpstream(p, () => fetchTmdbJson(p, t)),
    admit: admitLookup,
    // Background refreshes run in the server's root async context (captured
    // in src/instrumentation.ts), never inside the render that triggered
    // them, where Next's fetch de-duplication could replay its responses.
    detached: inRoot,
  };
  let cache: TmdbCache;
  const dir = tmdbDiskCacheOff() ? null : dataDir();
  if (!dir) {
    cache = createTmdbCache({
      ...common,
      store: null,
      disabledReason: tmdbDiskCacheOff() ? "TVLOG_TMDB_CACHE=off" : "no usable TVLOG_DATA_DIR",
    });
  } else {
    try {
      const { store, recreated } = openOrRecreateCacheStore(path.join(dir, "tmdb-cache.sqlite"), {
        checkpointPeak: "tmdbCache.checkpointMaxMs",
        writePeak: "tmdbCache.writeMaxMs",
      });
      cache = createTmdbCache({ ...common, store, sweepTimer: true });
      console.info("[tmdb-cache] open", { ...store.totals(), recreated });
    } catch (err) {
      const e = err as { name?: string; code?: string; errcode?: number };
      console.error("[tmdb-cache] failed to open; TMDB responses cached in memory only", {
        error: [e?.name, e?.code, e?.errcode].filter((x) => x !== undefined).join(":"),
      });
      cache = createTmdbCache({ ...common, store: null, disabledReason: "file failed to open" });
    }
  }
  return cache;
}

/** Server start (instrumentation.ts): open the disk tier and run its first sweep. */
export function startTmdbCache(): void {
  tmdbCache();
}

/** Non-sensitive cache state for /api/healthz. */
export function tmdbCacheHealth() {
  return tmdbCache().stats();
}

/** The shared path for every cached TMDB call: hot map → disk → TMDB. */
function cached<K, T>(
  map: Map<K, Hot<T>>,
  k: K,
  path: string,
  derive: (raw: unknown) => T,
): Promise<T> {
  return tmdbCache().memo(map, k, path, derive);
}

const trendingCache = new Map<string, Hot<TrendingShow[]>>();

/**
 * This week's trending TV shows (the home's Discover row), TV-only and with
 * posters (lib/discover). One list for every viewer, cached like any other
 * TMDB response (6 h fresh, stale-while-revalidate, last copy on failure);
 * `shared`, so fetching it never spends or is refused by a guest's lookup
 * allowance.
 */
export function getTrendingTv(): Promise<TrendingShow[]> {
  return tmdbCache().memo(trendingCache, "week", "/trending/tv/week", deriveTrendingTv, {
    shared: true,
  });
}

const recommendationsCache = new Map<number, Hot<RecommendedShow[]>>();

/**
 * TMDB's "more like this" for a show (GET /tv/{id}/recommendations, first
 * page), for the home's Discover row: the same list for every viewer, so
 * cached like other show data (3 days) and fetched `shared` (never a guest's
 * lookup allowance). TV only, with posters, no adult titles (lib/discover).
 */
export function getRecommendationsShared(id: number): Promise<RecommendedShow[]> {
  return tmdbCache().memo(recommendationsCache, id, `/tv/${id}/recommendations`, deriveRecommendations, {
    shared: true,
  });
}

async function tmdbFetch(
  path: string,
  query: string,
): Promise<TmdbRawResult[]> {
  const key = apiKey();
  if (!key) throw new TmdbError("TMDB_API_KEY not configured", 503);
  // Searches are never cached, so each one counts toward a guest's limit.
  await admitLookup();

  const url = new URL(`${apiBase()}${path}`);
  url.searchParams.set("api_key", key);
  url.searchParams.set("query", query);
  url.searchParams.set("include_adult", "false");
  logRequest(path);

  return countedUpstream(path, async () => {
    let res: Response;
    try {
      res = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = (err as { name?: string })?.name === "TimeoutError";
      throw new TmdbError(`TMDB request failed (${timedOut ? "timeout" : "network"})`, 503);
    }
    if (!res.ok) {
      throw new TmdbError(`TMDB request failed (${res.status})`, 503);
    }
    const body = (await res.json()) as { results?: TmdbRawResult[] };
    return body.results ?? [];
  });
}

export interface TmdbTitle {
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  year: string | null;
}

const titleCache = new Map<string, Hot<TmdbTitle>>();

export async function getTitle(
  type: MediaType,
  id: number,
): Promise<TmdbTitle> {
  const path = type === "tv" ? showDetailPath(id) : `/movie/${id}`;
  return cached(titleCache, `${type}:${id}`, path, (r) => {
    const normalized = normalize(r as TmdbRawResult, type);
    return {
      tmdbId: normalized.tmdbId,
      mediaType: type,
      title: normalized.title,
      year: normalized.year,
    };
  });
}

interface TmdbGenre {
  id: number;
  name: string;
}

interface TmdbCrewMember {
  job?: string;
  name?: string;
}

interface TmdbNetwork {
  name?: string;
}

interface TmdbDetailRaw {
  id: number;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  imdb_id?: string | null;
  genres?: TmdbGenre[];
  networks?: TmdbNetwork[];
  credits?: { crew?: TmdbCrewMember[] };
}

export interface WorkDetail {
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  releaseDate: string | null;
  genres: string[];
  posterPath: string | null;
  backdropPath: string | null;
  imdbId: string | null;
  mainCredit: string | null;
  mainCreditRole: "director" | "network" | null;
  posterUrl: (size: string) => string | null;
  backdropUrl: string | null;
}

function isoDate(date?: string): string | null {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  return `${date}T00:00:00.000Z`;
}

const detailCache = new Map<string, Hot<WorkDetail>>();

export async function getWorkDetail(
  type: MediaType,
  id: number,
): Promise<WorkDetail> {
  const path =
    type === "movie"
      ? `/movie/${id}?append_to_response=credits`
      : showDetailPath(id);
  return cached(detailCache, `${type}:${id}`, path, (r) =>
    deriveWorkDetail(type, r as TmdbDetailRaw),
  );
}

function deriveWorkDetail(type: MediaType, raw: TmdbDetailRaw): WorkDetail {

  const posterPath = raw.poster_path ?? null;
  const backdropPath = raw.backdrop_path ?? null;

  let mainCredit: string | null = null;
  let mainCreditRole: "director" | "network" | null = null;
  if (type === "movie") {
    const director = raw.credits?.crew?.find((c) => c.job === "Director");
    mainCredit = director?.name ?? null;
    mainCreditRole = mainCredit ? "director" : null;
  } else {
    mainCredit = raw.networks?.[0]?.name ?? null;
    mainCreditRole = mainCredit ? "network" : null;
  }

  const detail: WorkDetail = {
    tmdbId: raw.id,
    mediaType: type,
    title: (type === "movie" ? raw.title : raw.name) ?? "",
    releaseDate: isoDate(type === "movie" ? raw.release_date : raw.first_air_date),
    genres: (raw.genres ?? []).map((g) => g.name).filter(Boolean),
    posterPath,
    backdropPath,
    imdbId: type === "movie" ? (raw.imdb_id ?? null) : null,
    mainCredit,
    mainCreditRole,
    posterUrl: (size: string) =>
      posterPath ? `${TMDB_IMAGE_BASE_URL}/${size}${posterPath}` : null,
    backdropUrl: backdropPath
      ? `${TMDB_IMAGE_BASE_URL}/original${backdropPath}`
      : null,
  };
  return detail;
}

export interface TmdbSeasonSummary {
  seasonNumber: number;
  name: string;
  episodeCount: number;
  posterUrl: string | null;
  // Raw TMDB path, for a larger size than posterUrl's w185 (tmdbImageUrl).
  posterPath: string | null;
  airYear: string | null;
  // The premiere, "YYYY-MM-DD" (the home's Discover row), null when unknown.
  airDate: string | null;
  // TMDB's season overview ("" when it has none).
  overview: string;
}

export interface ShowDetail {
  tmdbId: number;
  title: string;
  year: string | null;
  overview: string;
  // TMDB's tagline ("Change the equation."), "" when it has none.
  tagline: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  // Raw TMDB paths, for callers that need another size (tmdbImageUrl).
  posterPath: string | null;
  backdropPath: string | null;
  seasons: TmdbSeasonSummary[];
  // TMDB's created_by, which arrives with the show detail at no extra cost.
  creators: { id: number; name: string; profilePath: string | null }[];
  // The newest aired episode (TMDB's last_episode_to_air), null before the
  // first airs; with `seasons` it gives the count of aired episodes.
  lastAired: { season: number; episode: number } | null;
  // TMDB's typical episode length in minutes (mean of episode_run_time),
  // null when it lists none — as it does for most newer shows.
  episodeRunTime: number | null;
  // For the home's Discover row (new seasons of shows you watch), from the
  // same response: when last_episode_to_air aired, the next episode TMDB
  // has scheduled (next_episode_to_air; airDate may be null when only
  // announced), TMDB's status ("Returning Series", "Ended", …) and its
  // adult flag.
  lastAiredDate: string | null;
  nextToAir: { season: number; episode: number; airDate: string | null } | null;
  status: string | null;
  adult: boolean;
  // For History's genre filter (the appview's show_meta, ./showGenres.ts):
  // TMDB's genres, its original language ("ja") and origin countries (["JP"]).
  genres: { id: number; name: string }[];
  originalLanguage: string | null;
  originCountry: string[];
  // From the same response's external_ids (null when TMDB has none, or for a
  // copy cached before it was requested): the show page's Wikipedia link.
  wikidataId: string | null;
}

interface TmdbSeasonRaw {
  season_number?: number;
  name?: string;
  episode_count?: number;
  poster_path?: string | null;
  air_date?: string | null;
  overview?: string;
}

interface TmdbShowRaw extends TmdbDetailRaw {
  overview?: string;
  tagline?: string;
  seasons?: TmdbSeasonRaw[];
  created_by?: { id?: number; name?: string; profile_path?: string | null }[];
  last_episode_to_air?: { season_number?: number; episode_number?: number; air_date?: string | null } | null;
  next_episode_to_air?: { season_number?: number; episode_number?: number; air_date?: string | null } | null;
  episode_run_time?: number[];
  status?: string;
  adult?: boolean;
  original_language?: string;
  origin_country?: string[];
  external_ids?: { wikidata_id?: unknown } | null;
}

const showDetailCache = new Map<number, Hot<ShowDetail>>();

/**
 * The show detail request, for every caller (show detail, work detail, title):
 * one cache entry per show. `external_ids` rides along (the Wikidata id
 * for the show page's reference links, src/lib/showLinks.ts) at no extra
 * request. Before 2026-12 the key was the bare `/tv/<id>`; signed-out
 * cache-only reads still fall back to such a row (getShowDetailCachedOnly).
 */
export function showDetailPath(id: number): string {
  return `/tv/${id}?append_to_response=external_ids`;
}

function meanPositive(xs: number[] | undefined): number | null {
  const ok = (xs ?? []).filter((x) => typeof x === "number" && x > 0);
  return ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
}

export async function getShowDetail(id: number): Promise<ShowDetail> {
  return cached(showDetailCache, id, showDetailPath(id), (r) =>
    deriveShowDetail(r as TmdbShowRaw),
  );
}

/** One of a show's title logos (TMDB images.logos), a PNG. */
export interface ShowLogoCandidate {
  filePath: string;
  aspectRatio: number;
}

/** What the show page uses from a show's images. */
export interface ShowImages {
  // Title logos, best first.
  logos: ShowLogoCandidate[];
  // Posters with no language (usually textless), best first: raw paths.
  textlessPosters: string[];
  // Backdrops in English, the original language or none, as TMDB lists them
  // (the show page's backdrop pick ranks them: src/lib/showBackdrop.ts).
  backdrops: {
    filePath: string;
    language: string | null;
    voteAverage: number;
    voteCount: number;
    aspectRatio: number;
    width: number;
  }[];
}

interface TmdbImageRaw {
  file_path?: string;
  aspect_ratio?: number;
  iso_639_1?: string | null;
  vote_average?: number;
  vote_count?: number;
  width?: number;
}

const showImagesCache = new Map<string, Hot<ShowImages>>();

/**
 * A show's title logos, textless posters and backdrops, from one request
 * (`/tv/<id>/images`, cached a week fresh, a month at most) made only by
 * the show and episode pages, `shared` so it never spends a guest's lookup
 * allowance; not appended to the show detail, whose key every row and page
 * shares (a new key there would refetch every cached show at once).
 * Logos, best first: English, then the show's original language, then
 * language-less; within each, the best voted, then the widest; PNGs only
 * (the image optimizer won't take SVG). Textless posters: language null,
 * 2:3, the best voted, then the most votes.
 */
export async function getShowImages(show: {
  tmdbId: number;
  originalLanguage: string | null;
}): Promise<ShowImages> {
  const langs = [...new Set(["en", show.originalLanguage ?? "en"])];
  const path = `/tv/${show.tmdbId}/images?include_image_language=${[...langs, "null"].join(",")}`;
  return tmdbCache().memo(
    showImagesCache,
    path,
    path,
    (r) => {
      const raw = r as { logos?: TmdbImageRaw[]; posters?: TmdbImageRaw[]; backdrops?: TmdbImageRaw[] };
      const logos = (raw.logos ?? []).filter(
        (l): l is TmdbImageRaw & { file_path: string; aspect_ratio: number } =>
          typeof l.file_path === "string" &&
          /^\/[A-Za-z0-9]+\.png$/.test(l.file_path) &&
          typeof l.aspect_ratio === "number" &&
          l.aspect_ratio > 0,
      );
      const rank = (l: TmdbImageRaw) => {
        const i = langs.indexOf(l.iso_639_1 ?? "");
        return i === -1 ? langs.length : i;
      };
      const posters = (raw.posters ?? []).filter(
        (p): p is TmdbImageRaw & { file_path: string } =>
          typeof p.file_path === "string" &&
          /^\/[A-Za-z0-9]+\.(jpg|png)$/.test(p.file_path) &&
          p.iso_639_1 == null &&
          typeof p.aspect_ratio === "number" &&
          Math.abs(p.aspect_ratio - 2 / 3) < 0.02,
      );
      return {
        logos: logos
          .sort(
            (a, b) =>
              rank(a) - rank(b) ||
              (b.vote_average ?? 0) - (a.vote_average ?? 0) ||
              (b.width ?? 0) - (a.width ?? 0),
          )
          .map((l) => ({ filePath: l.file_path, aspectRatio: l.aspect_ratio })),
        textlessPosters: posters
          .sort((a, b) => (b.vote_average ?? 0) - (a.vote_average ?? 0) || (b.vote_count ?? 0) - (a.vote_count ?? 0))
          .map((p) => p.file_path),
        backdrops: (raw.backdrops ?? [])
          .filter(
            (b): b is TmdbImageRaw & { file_path: string } =>
              typeof b.file_path === "string" && /^\/[A-Za-z0-9]+\.(jpg|png)$/.test(b.file_path),
          )
          .map((b) => ({
            filePath: b.file_path,
            language: b.iso_639_1 ?? null,
            voteAverage: b.vote_average ?? 0,
            voteCount: b.vote_count ?? 0,
            aspectRatio: b.aspect_ratio ?? 0,
            width: b.width ?? 0,
          })),
      };
    },
    { shared: true },
  );
}

/**
 * The show's backdrops added between two dates (TMDB's change log for the
 * show, `/tv/<id>/changes`, which takes at most 14 days a request): file
 * path -> the day it was added. TMDB's image lists carry no date; this is the
 * only place one exists. Not cached here (the season backdrop pick,
 * src/lib/seasonBackdrop.ts, stores what it concludes), counted as an
 * upstream call, never a guest's lookup.
 */
export async function getShowBackdropAdditions(tmdbId: number, start: string, end: string): Promise<Map<string, string>> {
  const path = `/tv/${tmdbId}/changes?start_date=${start}&end_date=${end}`;
  const raw = (await countedUpstream(path, () => fetchTmdbJson(path, 8_000))) as {
    changes?: { key?: string; items?: { action?: string; time?: string; value?: { backdrop?: { file_path?: string } } }[] }[];
  };
  const out = new Map<string, string>();
  for (const c of raw.changes ?? []) {
    if (c.key !== "images") continue;
    for (const it of c.items ?? []) {
      const file = it.value?.backdrop?.file_path;
      if (it.action === "added" && typeof file === "string" && typeof it.time === "string" && !out.has(file)) out.set(file, it.time.slice(0, 10));
    }
  }
  return out;
}

/**
 * getShowDetail for a show the viewer didn't ask about (the home's Friends
 * row: shows other people logged): the same cache entry, but fetched
 * `shared`, so it never spends or is refused by a guest's lookup allowance
 * and the row can't cost a guest their own browsing. At most ten per home
 * render, and almost always cached.
 */
export async function getShowDetailShared(id: number): Promise<ShowDetail> {
  return tmdbCache().memo(showDetailCache, id, showDetailPath(id), (r) => deriveShowDetail(r as TmdbShowRaw), {
    shared: true,
  });
}

/** "2026-12-18" (TMDB's date fields), else null. */
function isoDay(d: unknown): string | null {
  return typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

function deriveShowDetail(raw: TmdbShowRaw): ShowDetail {
  const posterPath = raw.poster_path ?? null;
  const backdropPath = raw.backdrop_path ?? null;

  const seasons: TmdbSeasonSummary[] = (raw.seasons ?? [])
    // TMDB lists an announced-but-empty season (episode_count 0, air_date
    // null — e.g. Adults' "Season 3" after a renewal) alongside the real ones.
    // Drop it here so every consumer (season list, one-season inline rule,
    // prev/next navigation, watched counts, the home's next-episode walk) sees
    // the same seasons, and its direct URL 404s. A season with episodes but no
    // or a future air date still counts.
    .filter(
      (s) => typeof s.season_number === "number" && (s.episode_count ?? 0) > 0,
    )
    .map((s) => ({
      seasonNumber: s.season_number as number,
      name: s.name ?? `Season ${s.season_number}`,
      episodeCount: s.episode_count ?? 0,
      posterUrl: s.poster_path
        ? `${TMDB_IMAGE_BASE_URL}/w185${s.poster_path}`
        : null,
      posterPath: s.poster_path ?? null,
      airYear: yearFromDate(s.air_date ?? undefined),
      airDate: isoDay(s.air_date),
      overview: s.overview?.trim() ?? "",
    }))
    // Specials (season 0) sort to the end; real seasons ascending.
    .sort((a, b) => {
      if (a.seasonNumber === 0) return 1;
      if (b.seasonNumber === 0) return -1;
      return a.seasonNumber - b.seasonNumber;
    });

  const detail: ShowDetail = {
    tmdbId: raw.id,
    title: raw.name ?? "",
    year: yearFromDate(raw.first_air_date),
    overview: raw.overview ?? "",
    tagline: typeof raw.tagline === "string" ? raw.tagline.trim() : "",
    posterUrl: posterPath ? `${TMDB_IMAGE_BASE_URL}/w500${posterPath}` : null,
    backdropUrl: backdropPath
      ? `${TMDB_IMAGE_BASE_URL}/original${backdropPath}`
      : null,
    posterPath,
    backdropPath,
    seasons,
    creators: (raw.created_by ?? [])
      .filter((c) => typeof c.id === "number" && c.name)
      .map((c) => ({
        id: c.id as number,
        name: c.name as string,
        profilePath: c.profile_path ?? null,
      })),
    lastAired:
      typeof raw.last_episode_to_air?.season_number === "number" &&
      typeof raw.last_episode_to_air?.episode_number === "number"
        ? {
            season: raw.last_episode_to_air.season_number,
            episode: raw.last_episode_to_air.episode_number,
          }
        : null,
    episodeRunTime: meanPositive(raw.episode_run_time),
    lastAiredDate: isoDay(raw.last_episode_to_air?.air_date),
    nextToAir:
      typeof raw.next_episode_to_air?.season_number === "number" &&
      typeof raw.next_episode_to_air?.episode_number === "number"
        ? {
            season: raw.next_episode_to_air.season_number,
            episode: raw.next_episode_to_air.episode_number,
            airDate: isoDay(raw.next_episode_to_air.air_date),
          }
        : null,
    status: typeof raw.status === "string" && raw.status ? raw.status : null,
    adult: raw.adult === true,
    genres: (raw.genres ?? [])
      .filter((g): g is { id: number; name: string } => typeof (g as { id?: unknown }).id === "number" && typeof g.name === "string" && g.name !== "")
      .map((g) => ({ id: g.id, name: g.name })),
    originalLanguage:
      typeof raw.original_language === "string" && /^[a-z]{2,3}$/i.test(raw.original_language)
        ? raw.original_language.toLowerCase()
        : null,
    originCountry: Array.isArray(raw.origin_country)
      ? raw.origin_country.filter((c): c is string => typeof c === "string" && /^[A-Z]{2}$/i.test(c)).map((c) => c.toUpperCase())
      : [],
    wikidataId: parseWikidataId(raw.external_ids?.wikidata_id),
  };
  sawShowDetail(detail);
  return detail;
}

export interface TmdbEpisode {
  episodeNumber: number;
  name: string;
  overview: string;
  airDate: string | null;
  tmdbId: string | null;
  // Raw still path (16:9 frame; build a URL with tmdbImageUrl). null is common
  // for unaired or very new episodes.
  stillPath: string | null;
  runtime: number | null;
}

interface TmdbEpisodeRaw {
  id?: number;
  episode_number?: number;
  name?: string;
  overview?: string;
  air_date?: string | null;
  still_path?: string | null;
  runtime?: number | null;
  guest_stars?: TmdbCastRaw[];
}

function normalizeEpisode(e: TmdbEpisodeRaw): TmdbEpisode {
  return {
    episodeNumber: e.episode_number as number,
    name: e.name ?? `Episode ${e.episode_number}`,
    overview: e.overview ?? "",
    airDate: e.air_date || null,
    tmdbId: typeof e.id === "number" ? String(e.id) : null,
    stillPath: e.still_path ?? null,
    runtime: typeof e.runtime === "number" && e.runtime > 0 ? e.runtime : null,
  };
}

const seasonEpisodesCache = new Map<string, Hot<TmdbEpisode[]>>();
const episodeIdCache = new Map<string, string | null>();
// Episode ids are tiny and many (every episode of every season listing read).
const EPISODE_ID_MAX = 50_000;
// A season's guest stars, seeded from the same season response as its
// episodes (no request of their own).
const seasonGuestsCache = new Map<string, TmdbPerson[]>();

/**
 * A season's mean episode runtime in minutes, ONLY from the season cache: no
 * request when the season hasn't been fetched yet (undefined), null when
 * TMDB lists no runtimes for it.
 */
export function cachedSeasonRuntime(
  showId: number,
  seasonNumber: number,
): number | null | undefined {
  const hit = seasonEpisodesCache.get(`${showId}:${seasonNumber}`);
  if (!hit) return undefined;
  return meanPositive(hit.value.map((e) => e.runtime ?? 0));
}

export async function getSeasonEpisodes(
  showId: number,
  seasonNumber: number,
): Promise<TmdbEpisode[]> {
  return cached(
    seasonEpisodesCache,
    `${showId}:${seasonNumber}`,
    `/tv/${showId}/season/${seasonNumber}`,
    (r) => deriveSeasonEpisodes(showId, seasonNumber, r as { episodes?: TmdbEpisodeRaw[] }),
  );
}

/** getSeasonEpisodes for the Friends row: same cache entry, fetched `shared` (see getShowDetailShared). */
export async function getSeasonEpisodesShared(showId: number, seasonNumber: number): Promise<TmdbEpisode[]> {
  return tmdbCache().memo(
    seasonEpisodesCache,
    `${showId}:${seasonNumber}`,
    `/tv/${showId}/season/${seasonNumber}`,
    (r) => deriveSeasonEpisodes(showId, seasonNumber, r as { episodes?: TmdbEpisodeRaw[] }),
    { shared: true },
  );
}

function deriveSeasonEpisodes(
  showId: number,
  seasonNumber: number,
  raw: { episodes?: TmdbEpisodeRaw[] },
): TmdbEpisode[] {
  const episodes: TmdbEpisode[] = (raw.episodes ?? [])
    .filter((e) => typeof e.episode_number === "number")
    .map(normalizeEpisode);

  hotSet(seasonGuestsCache, `${showId}:${seasonNumber}`, mergeGuestStars(raw.episodes));

  // The season payload already carries every episode id, so seed the
  // per-episode cache and spare later getEpisodeTmdbId calls a round-trip each.
  for (const ep of episodes) {
    hotSet(episodeIdCache, `${showId}:${seasonNumber}:${ep.episodeNumber}`, ep.tmdbId, EPISODE_ID_MAX);
  }

  return episodes;
}

export async function getEpisodeTmdbId(
  showId: number,
  season: number,
  episode: number,
): Promise<string | null> {
  const cacheKey = `${showId}:${season}:${episode}`;
  const cached = episodeIdCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let result: string | null = null;
  try {
    // Its own forever map (ids never change); the disk tier still applies.
    const raw = (await tmdbCache().loadRaw(
      `/tv/${showId}/season/${season}/episode/${episode}`,
    )) as TmdbDetailRaw;
    result = typeof raw.id === "number" ? String(raw.id) : null;
  } catch {
    result = null;
  }
  hotSet(episodeIdCache, cacheKey, result, EPISODE_ID_MAX);
  return result;
}

export const SEASON_GUEST_LIMIT = 20;

/**
 * Every episode's guest_stars merged by person: the episodes each is in, the
 * character they play in most of them (ties: the first seen), ordered by
 * episode count, then first appearance (episode order, then TMDB's billing).
 * Kept long enough to survive dropping the season's shown cast
 * (seasonGuestRow), which on a small-cast season is partly guests.
 */
function mergeGuestStars(episodes: TmdbEpisodeRaw[] | undefined): TmdbPerson[] {
  const byId = new Map<
    number,
    { first: number; p: TmdbCastRaw; episodes: number; roles: Map<string, number> }
  >();
  let seen = 0;
  const sorted = [...(episodes ?? [])].sort(
    (a, b) => (a.episode_number ?? 0) - (b.episode_number ?? 0),
  );
  for (const e of sorted) {
    const guests = [...(e.guest_stars ?? [])].sort(
      (a, b) => (a.order ?? 0) - (b.order ?? 0),
    );
    const inEpisode = new Set<number>();
    for (const g of guests) {
      if (typeof g.id !== "number" || !g.name) continue;
      let entry = byId.get(g.id);
      if (!entry) {
        entry = { first: seen++, p: g, episodes: 0, roles: new Map() };
        byId.set(g.id, entry);
      }
      if (!inEpisode.has(g.id)) {
        inEpisode.add(g.id);
        entry.episodes++;
      }
      if (g.character) {
        entry.roles.set(g.character, (entry.roles.get(g.character) ?? 0) + 1);
      }
    }
  }
  return [...byId.values()]
    .sort((a, b) => b.episodes - a.episodes || a.first - b.first)
    .slice(0, SEASON_GUEST_LIMIT + SHOW_CAST_LIMIT)
    .map(({ p, episodes, roles }) => {
      let role = "";
      let most = 0;
      for (const [character, n] of roles) {
        if (n > most) {
          role = character;
          most = n;
        }
      }
      return {
        id: p.id as number,
        name: p.name as string,
        role,
        profileUrl: tmdbImageUrl(p.profile_path, PROFILE_SIZE),
        episodeCount: episodes,
      };
    });
}

/**
 * The season page's Support group: the season's guest stars (from the season
 * response getSeasonEpisodes already fetched; empty when it hasn't been)
 * minus anyone in the Cast group as shown, capped at SEASON_GUEST_LIMIT.
 */
export function seasonGuestRow(
  showId: number,
  seasonNumber: number,
  cast: TmdbPerson[],
): TmdbPerson[] {
  const inCast = new Set(cast.map((p) => p.id));
  return (seasonGuestsCache.get(`${showId}:${seasonNumber}`) ?? [])
    .filter((p) => !inCast.has(p.id))
    .slice(0, SEASON_GUEST_LIMIT);
}

export interface TmdbPerson {
  id: number;
  name: string;
  // The line under the name: the character(s) for cast, the job(s) for crew.
  role: string;
  profileUrl: string | null;
  // Show-level credits only: episodes this person is credited on.
  episodeCount?: number;
}

interface TmdbCastRaw {
  id?: number;
  name?: string;
  character?: string;
  profile_path?: string | null;
  order?: number;
}

interface TmdbCrewRaw {
  id?: number;
  name?: string;
  job?: string;
  department?: string;
  profile_path?: string | null;
}

// Person cards are ~96 CSS px wide; w185 is soft on a 3x phone, so the
// optimizer gets the h632 rendition (~421px wide) to downscale from.
const PROFILE_SIZE = "h632";

function normalizePeople(raw: TmdbCastRaw[] | undefined): TmdbPerson[] {
  return (raw ?? [])
    .filter((p) => typeof p.id === "number" && p.name)
    .map((p) => ({
      id: p.id as number,
      name: p.name as string,
      role: p.character ?? "",
      profileUrl: tmdbImageUrl(p.profile_path, PROFILE_SIZE),
    }));
}

// Crew are ranked by their most prominent job: who made it first (creators,
// directors, writers, producers), then the department heads, then everyone
// else by department. Ranking by department alone puts a show's assistant
// directors ahead of its writers.
const KEY_JOBS: string[][] = [
  ["Creator"],
  ["Showrunner"],
  ["Director"],
  ["Writer", "Teleplay", "Screenplay", "Story", "Novel", "Characters"],
  ["Executive Producer"],
  ["Co-Executive Producer", "Producer"],
  ["Director of Photography", "Original Music Composer", "Music"],
  ["Editor", "Casting", "Production Design"],
];
const JOB_RANK = new Map(
  KEY_JOBS.flatMap((jobs, rank) => jobs.map((j) => [j, rank] as const)),
);
const DEPARTMENTS = [
  "Directing",
  "Writing",
  "Production",
  "Camera",
  "Editing",
  "Sound",
  "Art",
  "Costume & Make-Up",
  "Visual Effects",
  "Lighting",
  "Crew",
];
function jobRank(job: string, department: string | undefined): number {
  const key = JOB_RANK.get(job);
  if (key !== undefined) return key;
  const d = department ? DEPARTMENTS.indexOf(department) : -1;
  return KEY_JOBS.length + (d === -1 ? DEPARTMENTS.length : d);
}

export const CREW_LIMIT = 20;
const CREW_PER_TIER = 6;

interface CrewCredit {
  id: number;
  name: string;
  profilePath: string | null | undefined;
  department: string | undefined;
  jobs: string[];
  episodeCount?: number;
}

/**
 * Collapses per-job crew credits into one card per person (TMDB lists a
 * writer-director twice), ordered by their most prominent job, then by
 * episode count when known, then by TMDB's order; capped at CREW_PER_TIER per
 * key job tier and CREW_LIMIT overall. The
 * role line lists their jobs most prominent first.
 */
function rankCrew(credits: CrewCredit[]): TmdbPerson[] {
  const byId = new Map<
    number,
    { first: number; rank: number; jobs: { job: string; rank: number }[]; c: CrewCredit; episodes: number }
  >();
  credits.forEach((c, i) => {
    const jobs = c.jobs.map((job) => ({ job, rank: jobRank(job, c.department) }));
    const rank = Math.min(...jobs.map((j) => j.rank), jobRank("", c.department));
    const entry = byId.get(c.id);
    if (!entry) {
      byId.set(c.id, {
        first: i,
        rank,
        jobs,
        c,
        episodes: c.episodeCount ?? 0,
      });
      return;
    }
    entry.rank = Math.min(entry.rank, rank);
    entry.episodes = Math.max(entry.episodes, c.episodeCount ?? 0);
    for (const job of jobs) {
      if (!entry.jobs.some((j) => j.job === job.job)) entry.jobs.push(job);
    }
  });
  return [...byId.values()]
    .sort(
      (a, b) => a.rank - b.rank || b.episodes - a.episodes || a.first - b.first,
    )
    // At most a handful per key tier, so a long-running show's dozens of
    // directors don't push its writers and producers out of the row.
    .filter(
      (e, _, all) =>
        e.rank >= KEY_JOBS.length ||
        all.filter((o) => o.rank === e.rank).indexOf(e) < CREW_PER_TIER,
    )
    .slice(0, CREW_LIMIT)
    .map(({ c, jobs, episodes }) => ({
      id: c.id,
      name: c.name,
      // Stable sort: equally ranked jobs keep their given order.
      role: [...jobs].sort((a, b) => a.rank - b.rank).map((j) => j.job).join(", "),
      profileUrl: tmdbImageUrl(c.profilePath, PROFILE_SIZE),
      ...(episodes ? { episodeCount: episodes } : {}),
    }));
}

export interface EpisodeDetail extends TmdbEpisode {
  // Guest stars in TMDB's billing order, then the season regulars credited on
  // this episode, then the episode's crew (directors and writers first). TMDB
  // returns the same guest list and crew at the top level and under
  // credits.*; the top-level ones are used.
  guestStars: TmdbPerson[];
  cast: TmdbPerson[];
  crew: TmdbPerson[];
}

interface TmdbEpisodeDetailRaw extends TmdbEpisodeRaw {
  guest_stars?: TmdbCastRaw[];
  crew?: TmdbCrewRaw[];
  credits?: { cast?: TmdbCastRaw[] };
}

function crewCredits(raw: TmdbCrewRaw[] | undefined): CrewCredit[] {
  return (raw ?? [])
    .filter((p) => typeof p.id === "number" && p.name)
    .map((p) => ({
      id: p.id as number,
      name: p.name as string,
      profilePath: p.profile_path,
      department: p.department,
      jobs: p.job ? [p.job] : [],
    }));
}

const episodeDetailCache = new Map<string, Hot<EpisodeDetail>>();

/** One episode with its credits: one TMDB call, cached like the rest. */
export async function getEpisodeDetail(
  showId: number,
  season: number,
  episode: number,
): Promise<EpisodeDetail> {
  const cacheKey = `${showId}:${season}:${episode}`;
  return cached(
    episodeDetailCache,
    cacheKey,
    `/tv/${showId}/season/${season}/episode/${episode}?append_to_response=credits`,
    (r) => {
      const detail = deriveEpisodeDetail(episode, r as TmdbEpisodeDetailRaw);
      hotSet(episodeIdCache, cacheKey, detail.tmdbId, EPISODE_ID_MAX);
      return detail;
    },
  );
}

function deriveEpisodeDetail(episode: number, raw: TmdbEpisodeDetailRaw): EpisodeDetail {
  const detail: EpisodeDetail = {
    ...normalizeEpisode({ ...raw, episode_number: raw.episode_number ?? episode }),
    guestStars: normalizePeople(raw.guest_stars),
    cast: normalizePeople(raw.credits?.cast),
    crew: rankCrew(crewCredits(raw.crew)),
  };
  return detail;
}

interface TmdbAggregateCastRaw extends TmdbCastRaw {
  total_episode_count?: number;
  roles?: { character?: string; episode_count?: number }[];
}

interface TmdbAggregateCrewRaw extends TmdbCrewRaw {
  total_episode_count?: number;
  jobs?: { job?: string; episode_count?: number }[];
}

export interface ShowCredits {
  cast: TmdbPerson[];
  crew: TmdbPerson[];
}

// Series regulars only — aggregate_credits lists everyone who ever appeared
// (hundreds of people, ~0.5 MB for a long-running show); only the head of
// each list is kept in memory.
const SHOW_CAST_LIMIT = 15;
const showCreditsCache = new Map<number, Hot<ShowCredits>>();

/**
 * Show-level cast and crew from aggregate_credits (every season, with episode
 * counts), not /credits — /credits reflects only the latest season, so it
 * drops regulars who left (Stranger Things loses Natalia Dyer and Joe Keery)
 * and is short for long shows (The Simpsons: 6 people). Cast is kept in
 * TMDB's order, which is by episode count — its per-person `order` field
 * mixes billing indices from different seasons and would rank one-off guests
 * above recurring cast. The show's creators (from the show detail, already
 * fetched) lead the crew.
 */
export async function getShowCredits(
  showId: number,
  creators: { id: number; name: string; profilePath: string | null }[] = [],
): Promise<ShowCredits> {
  return cached(showCreditsCache, showId, `/tv/${showId}/aggregate_credits`, (r) =>
    deriveShowCredits(
      r as { cast?: TmdbAggregateCastRaw[]; crew?: TmdbAggregateCrewRaw[] },
      creators,
    ),
  );
}

/**
 * The head of an aggregate_credits cast list, in TMDB's order (by episode
 * count; see getShowCredits), each with the role they played most.
 */
function aggregateCast(raw: TmdbAggregateCastRaw[] | undefined): TmdbPerson[] {
  return (raw ?? [])
    .filter((p) => typeof p.id === "number" && p.name)
    .slice(0, SHOW_CAST_LIMIT)
    .map((p) => {
      // A role played in the most episodes is the one to show.
      const role = [...(p.roles ?? [])].sort(
        (a, b) => (b.episode_count ?? 0) - (a.episode_count ?? 0),
      )[0];
      return {
        id: p.id as number,
        name: p.name as string,
        role: role?.character ?? "",
        profileUrl: tmdbImageUrl(p.profile_path, PROFILE_SIZE),
        episodeCount: p.total_episode_count,
      };
    });
}

const seasonCreditsCache = new Map<string, Hot<ShowCredits>>();

/**
 * One season's cast and crew from the season's own aggregate_credits
 * (everyone in that season, episode counts within it), one request, mapped,
 * capped and ordered exactly like the show page's (deriveShowCredits), minus
 * the show's creators, who aren't a season's credit. /season/<n>/credits is
 * only TMDB's latest-episode billing, without episode counts.
 */
export async function getSeasonCredits(
  showId: number,
  seasonNumber: number,
): Promise<ShowCredits> {
  return cached(
    seasonCreditsCache,
    `${showId}:${seasonNumber}`,
    `/tv/${showId}/season/${seasonNumber}/aggregate_credits`,
    (r) =>
      deriveShowCredits(
        r as { cast?: TmdbAggregateCastRaw[]; crew?: TmdbAggregateCrewRaw[] },
        [],
      ),
  );
}

function deriveShowCredits(
  raw: { cast?: TmdbAggregateCastRaw[]; crew?: TmdbAggregateCrewRaw[] },
  creators: { id: number; name: string; profilePath: string | null }[],
): ShowCredits {
  const cast = aggregateCast(raw.cast);
  const crew = rankCrew([
    ...creators.map((c) => ({
      id: c.id,
      name: c.name,
      profilePath: c.profilePath,
      department: "Creator",
      jobs: ["Creator"],
    })),
    ...(raw.crew ?? [])
      .filter((p) => typeof p.id === "number" && p.name)
      .map((p) => ({
        id: p.id as number,
        name: p.name as string,
        profilePath: p.profile_path,
        department: p.department,
        // A person's jobs within the department, most episodes first.
        jobs: [...(p.jobs ?? [])]
          .sort((a, b) => (b.episode_count ?? 0) - (a.episode_count ?? 0))
          .map((j) => j.job)
          .filter((j): j is string => !!j),
        episodeCount: p.total_episode_count,
      })),
  ]);
  return { cast, crew };
}

export interface MovieDetail {
  tmdbId: number;
  title: string;
  year: string | null;
  runtime: number | null;
  genres: string[];
  overview: string;
  posterUrl: string | null;
  backdropUrl: string | null;
  cast: TmdbPerson[];
  crew: TmdbPerson[];
}

interface TmdbMovieRaw extends Omit<TmdbDetailRaw, "credits"> {
  overview?: string;
  runtime?: number | null;
  credits?: { cast?: TmdbCastRaw[]; crew?: TmdbCrewRaw[] };
}

// Top-billed cast only; a big film credits 100+ people.
const MOVIE_CAST_LIMIT = 20;
const movieDetailCache = new Map<number, Hot<MovieDetail>>();

/** A movie with its credits for the read-only movie page: one TMDB call. */
export async function getMovieDetail(id: number): Promise<MovieDetail> {
  return cached(movieDetailCache, id, `/movie/${id}?append_to_response=credits`, (r) =>
    deriveMovieDetail(r as TmdbMovieRaw),
  );
}

function deriveMovieDetail(raw: TmdbMovieRaw): MovieDetail {
  const detail: MovieDetail = {
    tmdbId: raw.id,
    title: raw.title ?? "",
    year: yearFromDate(raw.release_date),
    runtime:
      typeof raw.runtime === "number" && raw.runtime > 0 ? raw.runtime : null,
    genres: (raw.genres ?? []).map((g) => g.name).filter(Boolean),
    overview: raw.overview ?? "",
    posterUrl: tmdbImageUrl(raw.poster_path, "w500"),
    backdropUrl: tmdbImageUrl(raw.backdrop_path, "original"),
    // TMDB's cast order is billing order.
    cast: normalizePeople(raw.credits?.cast).slice(0, MOVIE_CAST_LIMIT),
    crew: rankCrew(crewCredits(raw.credits?.crew)),
  };
  return detail;
}

/** One title in a person's Shows or Movies row. */
export interface PersonCredit {
  tmdbId: number;
  mediaType: MediaType;
  title: string;
  year: string | null;
  posterUrl: string | null;
  // Character(s) for an acting credit, job(s) for a crew credit.
  role: string;
  // TV only: episodes across this person's credits on the show.
  episodeCount: number | null;
}

export interface PersonDetail {
  tmdbId: number;
  name: string;
  knownFor: string | null;
  birthday: string | null;
  deathday: string | null;
  biography: string;
  profileUrl: string | null;
  shows: PersonCredit[];
  movies: PersonCredit[];
  // TMDB credit ids per TV show id — every role and job, not just the capped
  // Shows row — for the show page's "episodes with this person" filter.
  tvCreditIds: Record<number, string[]>;
}

interface TmdbPersonCreditRaw {
  id?: number;
  credit_id?: string;
  media_type?: string;
  title?: string;
  name?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  genre_ids?: number[];
  vote_count?: number;
  episode_count?: number;
  character?: string;
  job?: string;
  department?: string;
}

interface TmdbPersonRaw {
  id: number;
  name?: string;
  known_for_department?: string;
  birthday?: string | null;
  deathday?: string | null;
  biography?: string;
  profile_path?: string | null;
  combined_credits?: {
    cast?: TmdbPersonCreditRaw[];
    crew?: TmdbPersonCreditRaw[];
  };
}

// Rows stop here; a prolific actor has 200+ credits.
export const PERSON_ROW_LIMIT = 30;
// Talk shows and news: guest spots that aren't roles.
const NOISE_GENRES = new Set([10767, 10763]);
// Appearing as themselves, or only in reused footage — not a role.
const SELF_ROLE = /^(self|himself|herself|themselves)\b|\(archive footage\)/i;

interface MergedCredit {
  raw: TmdbPersonCreditRaw;
  roles: { role: string; episodes: number }[];
  episodes: number;
}

/**
 * One entry per title (TMDB lists a title once per role or job), ordered
 * most-relevant first:
 *  1. real roles with a poster, then talk-show/news, "Self" and
 *     archive-footage appearances, then anything without a poster;
 *  2. within a tier, by TMDB vote count (how widely seen the title is — far
 *     steadier than its day-to-day popularity); for TV discounted for short
 *     stints (full weight from 10 episodes), so a one-off guest spot on a huge
 *     show doesn't outrank a lead role on a smaller one.
 */
function rankPersonCredits(
  credits: TmdbPersonCreditRaw[],
  mediaType: MediaType,
  personName: string,
  kind: "cast" | "crew",
): PersonCredit[] {
  const byId = new Map<number, MergedCredit>();
  for (const c of credits) {
    if (typeof c.id !== "number" || c.media_type !== mediaType) continue;
    const role = (kind === "cast" ? c.character : c.job)?.trim() ?? "";
    const episodes = c.episode_count ?? 0;
    let entry = byId.get(c.id);
    if (!entry) {
      entry = { raw: c, roles: [], episodes: 0 };
      byId.set(c.id, entry);
    }
    const existing = entry.roles.find((r) => r.role === role);
    if (existing) existing.episodes = Math.max(existing.episodes, episodes);
    else if (role) entry.roles.push({ role, episodes });
    // Different characters on one show are different episodes; one person's
    // crew jobs (writer + executive producer) overlap, so take the largest.
    entry.episodes =
      kind === "cast"
        ? entry.episodes + episodes
        : Math.max(entry.episodes, episodes);
  }

  const isSelf = (role: string) => SELF_ROLE.test(role) || role === personName;
  const scored = [...byId.values()].map((e) => {
    const realRoles = e.roles.filter((r) => !isSelf(r.role));
    const noise =
      kind === "cast" &&
      ((e.raw.genre_ids ?? []).some((g) => NOISE_GENRES.has(g)) ||
        (e.roles.length > 0 && realRoles.length === 0));
    // A real role hides a cameo as themselves on the same title.
    if (kind === "cast" && realRoles.length > 0) e.roles = realRoles;
    const tier = !e.raw.poster_path ? 2 : noise ? 1 : 0;
    const votes = e.raw.vote_count ?? 0;
    const score =
      mediaType === "tv"
        ? votes * Math.min(1, Math.max(1, e.episodes) / 10)
        : votes;
    return { e, tier, score };
  });
  scored.sort((a, b) => a.tier - b.tier || b.score - a.score);

  return scored.map(({ e }) => {
    const roles = [...e.roles]
      .sort((a, b) =>
        kind === "cast"
          ? b.episodes - a.episodes
          : jobRank(a.role, e.raw.department) -
            jobRank(b.role, e.raw.department),
      )
      .map((r) => r.role);
    return {
      tmdbId: e.raw.id as number,
      mediaType,
      title: (mediaType === "movie" ? e.raw.title : e.raw.name) ?? "",
      year: yearFromDate(
        mediaType === "movie" ? e.raw.release_date : e.raw.first_air_date,
      ),
      posterUrl: tmdbImageUrl(e.raw.poster_path, "w342"),
      // Character names often contain " / " themselves ("Natasha Romanoff /
      // Black Widow"), so several roles are comma-separated.
      role: roles.join(", "),
      episodeCount: mediaType === "tv" && e.episodes > 0 ? e.episodes : null,
    };
  });
}

/**
 * A row's credits. Actors get their acting credits (their crew credits only
 * when they have no acting ones of that kind); anyone known for something
 * else (directors, writers) gets their crew credits first, then any acting
 * credits not already listed — a director's talk-show appearances shouldn't
 * be the whole page.
 */
function personRow(raw: TmdbPersonRaw, mediaType: MediaType): PersonCredit[] {
  const name = raw.name ?? "";
  const credits = raw.combined_credits ?? {};
  const cast = rankPersonCredits(credits.cast ?? [], mediaType, name, "cast");
  const crew = rankPersonCredits(credits.crew ?? [], mediaType, name, "crew");
  let row: PersonCredit[];
  if ((raw.known_for_department ?? "Acting") === "Acting") {
    row = cast.length > 0 ? cast : crew;
  } else {
    const seen = new Set(crew.map((c) => c.tmdbId));
    row = [...crew, ...cast.filter((c) => !seen.has(c.tmdbId))];
  }
  return row.slice(0, PERSON_ROW_LIMIT);
}

const personDetailCache = new Map<number, Hot<PersonDetail>>();

/**
 * A person with their TV and movie credits for the person page: one TMDB call
 * (`combined_credits` appended — up to ~200 KB for a prolific actor), kept in
 * memory trimmed to the two capped rows.
 */
export async function getPersonDetail(id: number): Promise<PersonDetail> {
  return cached(
    personDetailCache,
    id,
    `/person/${id}?append_to_response=combined_credits`,
    (r) => derivePersonDetail(r as TmdbPersonRaw),
  );
}

function derivePersonDetail(raw: TmdbPersonRaw): PersonDetail {
  const detail: PersonDetail = {
    tmdbId: raw.id,
    name: raw.name ?? "",
    knownFor: raw.known_for_department || null,
    birthday: raw.birthday || null,
    deathday: raw.deathday || null,
    biography: raw.biography?.trim() ?? "",
    profileUrl: tmdbImageUrl(raw.profile_path, PROFILE_SIZE),
    shows: personRow(raw, "tv"),
    movies: personRow(raw, "movie"),
    tvCreditIds: tvCreditIds(raw),
  };
  return detail;
}

function tvCreditIds(raw: TmdbPersonRaw): Record<number, string[]> {
  const byShow: Record<number, string[]> = {};
  const credits = raw.combined_credits ?? {};
  for (const c of [...(credits.cast ?? []), ...(credits.crew ?? [])]) {
    if (c.media_type !== "tv" || typeof c.id !== "number" || !c.credit_id) {
      continue;
    }
    const ids = (byShow[c.id] ??= []);
    if (!ids.includes(c.credit_id)) ids.push(c.credit_id);
  }
  return byShow;
}

/** One episode a person is credited on, straight from TMDB's credit record. */
export interface PersonEpisode {
  seasonNumber: number;
  episodeNumber: number;
  name: string;
  airDate: string | null;
  runtime: number | null;
  stillPath: string | null;
}

interface CreditEpisodes {
  showId: number | null;
  // Character for an acting credit, job for a crew one.
  role: string;
  episodes: PersonEpisode[];
  // False for a season-level credit (a series regular, a season's producer):
  // TMDB then lists the seasons, not the episodes (its `episodes` holds only
  // stray extras, e.g. specials), so the list doesn't say which episodes.
  complete: boolean;
}

interface TmdbCreditRaw {
  credit_type?: string;
  job?: string;
  media?: {
    id?: number;
    character?: string;
    episodes?: (TmdbEpisodeRaw & { season_number?: number })[];
    seasons?: { season_number?: number }[];
  };
}

const creditEpisodesCache = new Map<string, Hot<CreditEpisodes>>();

/**
 * `GET /credit/<id>` — one person's role on one show, with the episodes it
 * covers. A guest credit lists its episodes (each with name, air date, still
 * and runtime) and, sometimes, the seasons they fall in; a season-level credit
 * lists seasons with no episodes in them. So the episode list is trusted only
 * when it is non-empty and every listed season has an episode in it.
 */
async function getCreditEpisodes(creditId: string): Promise<CreditEpisodes> {
  return cached(
    creditEpisodesCache,
    creditId,
    `/credit/${encodeURIComponent(creditId)}`,
    (r) => deriveCreditEpisodes(r as TmdbCreditRaw),
  );
}

function deriveCreditEpisodes(raw: TmdbCreditRaw): CreditEpisodes {
  const media = raw.media ?? {};
  const episodes: PersonEpisode[] = (media.episodes ?? [])
    .filter(
      (e) =>
        typeof e.season_number === "number" &&
        typeof e.episode_number === "number",
    )
    .map((e) => {
      const ep = normalizeEpisode(e);
      return {
        seasonNumber: e.season_number as number,
        episodeNumber: ep.episodeNumber,
        name: ep.name,
        airDate: ep.airDate,
        runtime: ep.runtime,
        stillPath: ep.stillPath,
      };
    });
  const seasonsWithEpisodes = new Set(episodes.map((e) => e.seasonNumber));
  const complete =
    episodes.length > 0 &&
    (media.seasons ?? []).every(
      (s) =>
        typeof s.season_number !== "number" ||
        seasonsWithEpisodes.has(s.season_number),
    );
  const result: CreditEpisodes = {
    showId: typeof media.id === "number" ? media.id : null,
    role:
      (raw.credit_type === "cast" ? media.character : raw.job)?.trim() ?? "",
    episodes,
    complete,
  };
  return result;
}

export interface PersonShowEpisodes {
  personId: number;
  name: string;
  profileUrl: string | null;
  // Characters and jobs, most episodes first.
  roles: string[];
  // Every episode across the person's credits on the show, deduped, in
  // season/episode order (specials included, wherever TMDB lists them).
  episodes: PersonEpisode[];
}

/**
 * The episodes of one show a person is in: the person (usually already cached
 * from their page) plus one `/credit` call per role or job they had on it,
 * unioned. null when they have no credit on the show or any of their credits
 * is season-level — then the page can't say which episodes, so it shows the
 * whole show instead.
 */
export async function getPersonShowEpisodes(
  personId: number,
  showId: number,
): Promise<PersonShowEpisodes | null> {
  const person = await getPersonDetail(personId);
  const creditIds = person.tvCreditIds[showId] ?? [];
  if (creditIds.length === 0) return null;
  const credits = await Promise.all(creditIds.map(getCreditEpisodes));
  if (credits.some((c) => !c.complete || c.showId !== showId)) return null;

  const byKey = new Map<string, PersonEpisode>();
  for (const c of credits) {
    for (const e of c.episodes) {
      byKey.set(`${e.seasonNumber}-${e.episodeNumber}`, e);
    }
  }
  const roles = [...credits]
    .sort((a, b) => b.episodes.length - a.episodes.length)
    .map((c) => c.role)
    .filter((r, i, all) => r && all.indexOf(r) === i);
  return {
    personId: person.tmdbId,
    name: person.name,
    profileUrl: person.profileUrl,
    roles,
    episodes: [...byKey.values()].sort(
      (a, b) =>
        a.seasonNumber - b.seasonNumber || a.episodeNumber - b.episodeNumber,
    ),
  };
}

export async function search(
  query: string,
  type: SearchType,
): Promise<TmdbSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  if (type === "movie") {
    const results = await tmdbFetch("/search/movie", trimmed);
    return results.map((r) => normalize(r, "movie"));
  }

  if (type === "tv") {
    const results = await tmdbFetch("/search/tv", trimmed);
    return results.map((r) => normalize(r, "tv"));
  }

  const results = await tmdbFetch("/search/multi", trimmed);
  return results
    .filter((r) => r.media_type === "movie" || r.media_type === "tv")
    .map((r) => normalize(r, r.media_type as MediaType));
}

/**
 * TMDB TV search with the fields the redesigned search shows on a row
 * (src/lib/showSearch.ts): original title, origin country, genres, votes.
 * Uncached here, like search(); showSearch keeps its own short cache.
 */
export interface TmdbTvSearchHit {
  tmdbId: number;
  title: string;
  originalTitle: string | null;
  year: string | null;
  posterPath: string | null;
  countries: string[];
  language: string | null;
  genreIds: number[];
  votes: number;
  popularity: number;
}

export async function searchTvRich(query: string): Promise<TmdbTvSearchHit[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const results = await tmdbFetch("/search/tv", trimmed);
  return results.map((r) => ({
    tmdbId: r.id,
    title: r.name ?? "",
    originalTitle: r.original_name && r.original_name !== r.name ? r.original_name : null,
    year: yearFromDate(r.first_air_date),
    posterPath: r.poster_path ?? null,
    countries: Array.isArray(r.origin_country) ? r.origin_country.filter((c) => typeof c === "string") : [],
    language: r.original_language ?? null,
    genreIds: Array.isArray(r.genre_ids) ? r.genre_ids.filter((g) => typeof g === "number") : [],
    votes: typeof r.vote_count === "number" ? r.vote_count : 0,
    popularity: typeof r.popularity === "number" ? r.popularity : 0,
  }));
}

/** TMDB person search (uncached, like show search: each one spends a guest lookup). */
export async function searchPeople(query: string): Promise<TmdbPersonSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const results = await tmdbFetch("/search/person", trimmed);
  return derivePersonSearch(results);
}

/**
 * Link previews (src/lib/preview): the show, season and person lookups a
 * signed-out crawler's request makes. The same cache entries as the pages',
 * fetched `shared` (never a guest's allowance) but admitted by the previews'
 * own budget, so a crawler storm is capped on its own and can't starve
 * signed-in users. `admit` throws to refuse a miss.
 */
export interface PreviewAdmit {
  admit: () => void;
}

export function getShowDetailForPreview(id: number, opts: PreviewAdmit): Promise<ShowDetail> {
  return tmdbCache().memo(showDetailCache, id, showDetailPath(id), (r) => deriveShowDetail(r as TmdbShowRaw), {
    shared: true,
    admit: opts.admit,
  });
}

export function getSeasonEpisodesForPreview(
  showId: number,
  seasonNumber: number,
  opts: PreviewAdmit,
): Promise<TmdbEpisode[]> {
  return tmdbCache().memo(
    seasonEpisodesCache,
    `${showId}:${seasonNumber}`,
    `/tv/${showId}/season/${seasonNumber}`,
    (r) => deriveSeasonEpisodes(showId, seasonNumber, r as { episodes?: TmdbEpisodeRaw[] }),
    { shared: true, admit: opts.admit },
  );
}

export function getPersonDetailForPreview(id: number, opts: PreviewAdmit): Promise<PersonDetail> {
  return tmdbCache().memo(
    personDetailCache,
    id,
    `/person/${id}?append_to_response=combined_credits`,
    (r) => derivePersonDetail(r as TmdbPersonRaw),
    { shared: true, admit: opts.admit },
  );
}

/**
 * Signed-out renders (a note's link preview): only what the TMDB cache
 * already holds, memory or disk, stale or not. Never a TMDB request, not even
 * a background refresh; a miss throws (tmdbCache TmdbNotCached) and the
 * caller draws without it.
 */
export async function getShowDetailCachedOnly(id: number): Promise<ShowDetail> {
  const derive = (r: unknown) => deriveShowDetail(r as TmdbShowRaw);
  try {
    return await tmdbCache().memo(showDetailCache, id, showDetailPath(id), derive, { shared: true, cacheOnly: true });
  } catch (err) {
    if (!(err instanceof TmdbNotCached)) throw err;
    // A row cached under the key used before external_ids rode along (kept up
    // to 30 days): still the same show detail.
    return tmdbCache().memo(legacyShowDetailCache, id, `/tv/${id}`, derive, { shared: true, cacheOnly: true });
  }
}

const legacyShowDetailCache = new Map<number, Hot<ShowDetail>>();

export function getSeasonEpisodesCachedOnly(showId: number, seasonNumber: number): Promise<TmdbEpisode[]> {
  return tmdbCache().memo(
    seasonEpisodesCache,
    `${showId}:${seasonNumber}`,
    `/tv/${showId}/season/${seasonNumber}`,
    (r) => deriveSeasonEpisodes(showId, seasonNumber, r as { episodes?: TmdbEpisodeRaw[] }),
    { shared: true, cacheOnly: true },
  );
}
