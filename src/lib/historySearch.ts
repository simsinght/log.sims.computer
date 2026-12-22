/**
 * /history's search and filters (src/lib/historyFilter.ts says what the URL
 * asks for), matched on the server over ALL of the account's TV episode
 * watches, never just the page the browser has loaded:
 *
 *  - Text: every word of the search appears somewhere in the log's show
 *    title, its episode title, its note (the private note in the diary space
 *    when there is one, else the public one) or its tags. Case and accents
 *    don't matter.
 *  - Tags: the log carries any of the chosen tags.
 *  - Binge: the log's season (Episodes, Seasons) or show (Shows) is at that
 *    binge stage, by the same showStats() the rows' badges come from.
 *
 * A Shows/Seasons row is in when any of its logs passes; its stats stay the
 * whole show's/season's.
 *
 * Where the watches come from (readers.historyFilterWatches): the appview's
 * `watches` table when the index is ready (store.episodeWatchFacts, cached
 * here per account until its next write), else the in-memory watch index
 * (one full diary scan when cold, as the unfiltered Shows view already
 * does). Titles come from the TMDB cache: one show detail per show and one
 * season listing per watched season — the same requests paging through the
 * whole Shows view makes, cached on disk for weeks once made.
 */
import type { EpisodeWatch } from "@/lib/watchIndex";
import type { WatchRecord } from "@/lib/atproto/records";
import { WATCH_COLLECTION } from "@/lib/atproto/records";
import { mapLimit, TMDB_CONCURRENCY } from "@/lib/recentWatches";
import { historySeasonEpisodes, historyShowDetail } from "@/lib/historyLookups";
import { enrichShowGroups } from "@/lib/historyShows";
import { enrichSeasonGroups } from "@/lib/historySeasons";
import type { BingeLevel, StatWatch } from "@/lib/showStats";
import {
  bingeMatches,
  normalizeText,
  queryTokens,
  ratingMatches,
  type HistoryFilter,
} from "@/lib/historyFilter";
import { singleton } from "@/lib/singleton";
import { byCount, isOwnTag, type TagUse } from "@/lib/tags";

export type FilterView = "episodes" | "seasons" | "shows";

// Season listings fetched at once for episode titles (one cached TMDB
// request each).
const SEASON_CONCURRENCY = 6;
// Cached binge levels are dropped after this long even without a write: they
// also depend on TMDB runtimes, which can change.
const BINGE_TTL_MS = 10 * 60 * 1000;
// Accounts whose watches/levels are kept in memory at once.
const CACHE_ACCOUNTS = 32;

/** isEpisodeRow's rule: a positive integer show id, a season and an episode. */
export function isFilterableWatch(w: {
  tmdbId: string;
  season: number;
  episode: number;
}): boolean {
  const id = Number(w.tmdbId);
  return (
    Number.isInteger(id) &&
    id > 0 &&
    Number.isInteger(w.season) &&
    Number.isInteger(w.episode)
  );
}

const seasonKey = (w: { tmdbId: string | number; season: number }) =>
  `${w.tmdbId}:${w.season}`;

// --- binge levels ----------------------------------------------------------

export interface BingeLevels {
  // By tmdbId: the Shows view's level (all seasons pooled).
  shows: Map<string, BingeLevel>;
  // By "tmdbId:season": the Seasons view's level (that season alone).
  seasons: Map<string, BingeLevel>;
  // False when a TMDB lookup failed (other than "not found"): a level may
  // then lack a runtime it would otherwise use, so it isn't kept.
  complete: boolean;
}

const notFound = (err: unknown) =>
  (err as { upstream?: number })?.upstream === 404;

/**
 * Every show's and season's binge level, exactly as the Shows and Seasons
 * rows compute them (enrichShowGroups / enrichSeasonGroups: one cached show
 * detail per show, one cached season listing per watched season, showStats).
 */
export async function computeBingeLevels(
  watches: readonly EpisodeWatch[]
): Promise<BingeLevels> {
  const byShow = new Map<string, StatWatch[]>();
  const bySeason = new Map<
    string,
    { tmdbId: number; season: number; watches: StatWatch[] }
  >();
  for (const w of watches) {
    if (!isFilterableWatch(w)) continue;
    let s = byShow.get(w.tmdbId);
    if (!s) byShow.set(w.tmdbId, (s = []));
    s.push(w);
    if (w.season < 0) continue;
    const k = seasonKey(w);
    let g = bySeason.get(k);
    if (!g)
      bySeason.set(
        k,
        (g = { tmdbId: Number(w.tmdbId), season: w.season, watches: [] })
      );
    g.watches.push(w);
  }
  const showGroups = [...byShow].map(([id, ws]) => ({
    tmdbId: Number(id),
    lastIso: "",
    watches: ws,
  }));
  const seasonGroups = [...bySeason.values()].map((g) => ({
    ...g,
    lastIso: "",
  }));
  // Warm the TMDB lookups the rows below make, noting any that fail (the
  // row code swallows failures).
  let failed = 0;
  const miss = (err: unknown) => {
    if (!notFound(err)) failed++;
  };
  await Promise.all([
    mapLimit(showGroups, TMDB_CONCURRENCY, (g) =>
      historyShowDetail(g.tmdbId).then(() => {}, miss)
    ),
    mapLimit(seasonGroups, SEASON_CONCURRENCY, (g) =>
      historySeasonEpisodes(g.tmdbId, g.season).then(() => {}, miss)
    ),
  ]);
  const shows = await enrichShowGroups(showGroups);
  const seasons = await enrichSeasonGroups(seasonGroups);
  return {
    shows: new Map(shows.map((s) => [String(s.tmdbId), s.stats.bingeLevel])),
    seasons: new Map(seasons.map((s) => [seasonKey(s), s.stats.bingeLevel])),
    complete: failed === 0,
  };
}

interface CacheEntry {
  key: string;
  at: number;
  watches?: EpisodeWatch[];
  binge?: Promise<BingeLevels>;
}

const cache = singleton("__tvlogHistorySearch", () => new Map<string, CacheEntry>());

/**
 * The cache entry for an account at `key` (the appview's change generation):
 * a different key, or an entry past BINGE_TTL_MS, starts a fresh one.
 */
function entryFor(did: string, key: string, now: number): CacheEntry {
  let e = cache.get(did);
  if (!e || e.key !== key || now - e.at > BINGE_TTL_MS) {
    e = { key, at: now };
    cache.delete(did);
    cache.set(did, e);
    while (cache.size > CACHE_ACCOUNTS)
      cache.delete(cache.keys().next().value as string);
  }
  return e;
}

/** The account's watches from `read`, kept until the account's next write (`key`). */
export function cachedWatches(
  did: string,
  key: string,
  read: () => EpisodeWatch[],
  now = Date.now()
): EpisodeWatch[] {
  const e = entryFor(did, key, now);
  return (e.watches ??= read());
}

/**
 * Binge levels for the account. With a `key` (index path) they are computed
 * once per account until its next write or BINGE_TTL_MS; without one (the
 * in-memory watch index, whose array changes in place) every time.
 */
export function bingeLevelsFor(
  did: string,
  key: string | null,
  watches: readonly EpisodeWatch[],
  now = Date.now()
): Promise<BingeLevels> {
  if (key === null) return computeBingeLevels(watches);
  const e = entryFor(did, key, now);
  if (!e.binge) {
    const p = computeBingeLevels(watches);
    e.binge = p;
    // A failure, or levels missing a TMDB lookup, are not kept: the next
    // request tries again.
    const drop = () => {
      if (e.binge === p) e.binge = undefined;
    };
    p.then((l) => {
      if (!l.complete) drop();
    }, drop);
  }
  return e.binge;
}

/** Test hook: forget every cached account. */
export function clearHistorySearchCache(): void {
  cache.clear();
}

// --- titles ----------------------------------------------------------------

export interface Titles {
  // By tmdbId.
  shows: Map<string, string>;
  // By "tmdbId:season:episode".
  episodes: Map<string, string>;
}

/** Show and episode titles for every watched show and season, from the TMDB cache. */
export async function loadTitles(
  watches: readonly EpisodeWatch[]
): Promise<Titles> {
  const ids = [
    ...new Set(watches.filter(isFilterableWatch).map((w) => w.tmdbId)),
  ];
  const pairs = [
    ...new Map(
      watches
        .filter(isFilterableWatch)
        .map((w) => [seasonKey(w), { id: Number(w.tmdbId), season: w.season }])
    ).values(),
  ];
  const shows = new Map<string, string>();
  const episodes = new Map<string, string>();
  await Promise.all([
    mapLimit(ids, TMDB_CONCURRENCY, async (id) => {
      const d = await historyShowDetail(Number(id)).catch(() => null);
      if (d?.title) shows.set(id, d.title);
    }),
    mapLimit(pairs, SEASON_CONCURRENCY, async ({ id, season }) => {
      const eps = await historySeasonEpisodes(id, season).catch(() => null);
      for (const e of eps ?? [])
        if (e.name) episodes.set(`${id}:${season}:${e.episodeNumber}`, e.name);
    }),
  ]);
  return { shows, episodes };
}

// --- matching --------------------------------------------------------------

export interface MatchContext {
  titles?: Titles;
  binge?: BingeLevels;
  // The account's shows carrying every chosen genre (the appview's
  // show_genres; src/lib/showGenres.ts). Needed for a genre filter.
  genreShows?: ReadonlySet<string>;
  // The account's ratings by record key ("<tmdbId>", "<tmdbId>-s<season>";
  // the appview's ratings). Needed for a rating filter.
  ratings?: ReadonlyMap<string, number>;
  // The account's favorites by record key (show / season / episode). Needed
  // for the Liked filter.
  favorites?: ReadonlySet<string>;
}

/**
 * The logs that pass `filter` (see the top of this file), in the order
 * given. `view` picks whose binge level counts: the show's on Shows, the
 * season's otherwise. Needs ctx.titles for a search and ctx.binge for a
 * binge filter (without them nothing passes those clauses).
 */
export function matchWatches(
  watches: readonly EpisodeWatch[],
  filter: HistoryFilter,
  ctx: MatchContext,
  view: FilterView
): EpisodeWatch[] {
  const tokens = queryTokens(filter.q);
  const tags = new Set(filter.tags);
  const showTitle = new Map<string, string>();
  const titleOf = (id: string) => {
    let t = showTitle.get(id);
    if (t === undefined)
      showTitle.set(id, (t = normalizeText(ctx.titles?.shows.get(id) ?? "")));
    return t;
  };
  return watches.filter((w) => {
    if (!isFilterableWatch(w)) return false;
    if (
      tags.size > 0 &&
      !(w.tags ?? []).some((t) => tags.has(t.trim().toLowerCase()))
    )
      return false;
    if (filter.genres.length > 0 && !ctx.genreShows?.has(w.tmdbId)) return false;
    if (filter.liked) {
      // Only what is a favorite itself, on its own view.
      const key =
        view === "shows" ? w.tmdbId : view === "seasons" ? `${w.tmdbId}-s${w.season}` : `${w.tmdbId}-s${w.season}e${w.episode}`;
      if (!ctx.favorites?.has(key)) return false;
    }
    if (filter.rating !== null) {
      // Only what is rated itself: the season's own rating on Seasons, the
      // show's own on Shows; episodes have no ratings, so nothing on Episodes.
      const r =
        view === "shows"
          ? ctx.ratings?.get(w.tmdbId)
          : view === "seasons"
            ? ctx.ratings?.get(`${w.tmdbId}-s${w.season}`)
            : undefined;
      if (!ratingMatches(r, filter.rating)) return false;
    }
    if (filter.binge !== null) {
      const level =
        view === "shows"
          ? ctx.binge?.shows.get(w.tmdbId)
          : ctx.binge?.seasons.get(seasonKey(w));
      if (level === undefined || !bingeMatches(level, filter.binge))
        return false;
    }
    if (tokens.length > 0) {
      const hay = [
        titleOf(w.tmdbId),
        normalizeText(
          ctx.titles?.episodes.get(`${w.tmdbId}:${w.season}:${w.episode}`) ?? ""
        ),
        w.note ? normalizeText(w.note) : "",
        ...(w.tags ?? []).map(normalizeText),
      ].join("\n");
      if (!tokens.every((t) => hay.includes(t))) return false;
    }
    return true;
  });
}

/** Every watch of a show with a matched log: the Shows rows' input (their stats are the whole show's). */
export function watchesOfMatchedShows(
  all: readonly EpisodeWatch[],
  matched: readonly EpisodeWatch[]
): EpisodeWatch[] {
  const ids = new Set(matched.map((w) => w.tmdbId));
  return all.filter((w) => ids.has(w.tmdbId));
}

/** Every watch of a season with a matched log: the Seasons rows' input. */
export function watchesOfMatchedSeasons(
  all: readonly EpisodeWatch[],
  matched: readonly EpisodeWatch[]
): EpisodeWatch[] {
  const keys = new Set(matched.map(seasonKey));
  return all.filter((w) => keys.has(seasonKey(w)));
}

// --- the Episodes view's pages ------------------------------------------------

const msOf = (w: EpisodeWatch) => {
  const t = Date.parse(w.watchedAt);
  return Number.isNaN(t) ? 0 : t;
};

/** Episodes order: newest watch first, undated last, ties by rkey (newest first). */
function byWatchedDesc(a: EpisodeWatch, b: EpisodeWatch): number {
  const d = msOf(b) - msOf(a);
  return d !== 0 ? d : a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0;
}

const CURSOR_RE = /^(\d{1,15}):([A-Za-z0-9._:~-]{1,512})$/;

export function isValidFilteredCursor(c: string): boolean {
  return CURSOR_RE.test(c);
}

/**
 * One page of matched logs in Episodes order, after `cursor` (the last log
 * of the previous page, "<ms>:<rkey>"), and the cursor for the next.
 */
export function filteredEpisodesPage(
  matched: readonly EpisodeWatch[],
  limit: number,
  cursor?: string
): { watches: EpisodeWatch[]; cursor?: string } {
  const sorted = [...matched].sort(byWatchedDesc);
  let start = 0;
  const m = cursor ? CURSOR_RE.exec(cursor) : null;
  if (m) {
    const ms = Number(m[1]);
    const rkey = m[2];
    start = sorted.findIndex(
      (w) => msOf(w) < ms || (msOf(w) === ms && w.rkey < rkey)
    );
    if (start < 0) start = sorted.length;
  }
  const page = sorted.slice(start, start + limit);
  const last = page[page.length - 1];
  return {
    watches: page,
    ...(start + limit < sorted.length && last
      ? { cursor: `${msOf(last)}:${last.rkey}` }
      : {}),
  };
}

/** A matched log as the Episodes rows' enrichment reads it (enrichEpisodeWatches). */
export function asWatchRecord(did: string, w: EpisodeWatch): WatchRecord {
  return {
    uri: `at://${did}/${WATCH_COLLECTION}/${w.rkey}`,
    tmdbId: w.tmdbId,
    watchedAt: w.watchedAt,
    ...(w.watchedAtPrecision
      ? { watchedAtPrecision: w.watchedAtPrecision }
      : {}),
    rewatch: false,
    season: w.season,
    episode: w.episode,
    tags: w.tags ?? [],
    ...(w.note ? { note: w.note } : {}),
  };
}

// --- tags --------------------------------------------------------------------

/**
 * The account's own tags over its TV episode logs (src/lib/tags.ts): each
 * with how many logs carry it and its newest watch. Lowercased; the
 * importer's tag left out. The one source of /history's tag filter and the
 * log sheet's suggestions.
 */
export function tagUsage(watches: readonly EpisodeWatch[]): TagUse[] {
  const uses = new Map<string, TagUse>();
  for (const w of watches) {
    if (!isFilterableWatch(w)) continue;
    const parsed = w.watchedAt ? Date.parse(w.watchedAt) : NaN;
    const ms = Number.isNaN(parsed) ? -Infinity : parsed;
    for (const tag of new Set((w.tags ?? []).map((t) => t.trim().toLowerCase()))) {
      if (!isOwnTag(tag)) continue;
      const u = uses.get(tag);
      if (u) {
        u.count++;
        if (ms > u.lastMs) u.lastMs = ms;
      } else uses.set(tag, { tag, count: 1, lastMs: ms });
    }
  }
  return [...uses.values()];
}

/** The tags the account has used on its TV episode logs, most used first (ties by name). */
export function tagCounts(
  watches: readonly EpisodeWatch[]
): { tag: string; count: number }[] {
  return byCount(tagUsage(watches)).map(({ tag, count }) => ({ tag, count }));
}
