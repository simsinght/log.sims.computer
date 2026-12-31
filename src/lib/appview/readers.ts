/**
 * THE seam between pages and the appview index. Each reader takes the
 * signed-in caller's agent (its DID keys every query — no reader ever takes a
 * DID from anywhere else) and routing, and answers from the index when
 * indexReadiness() says it is usable for that account; otherwise it calls the
 * page's original PDS function, unchanged. Both paths return the same shapes:
 * where a PDS path ran a transform over listRecords values, the index path
 * runs the SAME transform over the stored raw record values.
 *
 * What stays on the PDS, by design:
 *  - spaces-routed accounts (indexReadiness: "spaces-not-served");
 *  - the shared watchlist (other members' entries are not indexed);
 *  - writes: the index may locate a record, the PDS copy is what is modified
 *    (see findWorkItem in records.ts).
 */
import type { Agent } from "@atproto/api";
import type { RecordRouting } from "@/lib/atproto/routing";
import {
  getShowListItem,
  listWatchlist,
  LIST_ITEM_COLLECTION,
  shelvedTvIds,
  toCurrentlyWatching,
  toRecentWatchlistAdds,
  toWatchlistShows,
  type WatchlistShow,
  pickShowItem,
  toShowListItem,
  toWatchRecord,
  WATCH_COLLECTION,
  type ShowListItem,
} from "@/lib/atproto/records";
import { getHistoryPage, historyEntries, HISTORY_PAGE_SIZE, type HistoryPage } from "@/lib/history";
import {
  byEpisodeThenWatched,
  getAllWatches,
  getShowWatches,
  toEpisodeWatch,
  type EpisodeWatch,
} from "@/lib/watchIndex";
import {
  decodeShowsCursor,
  encodeShowsCursor,
  enrichShowGroups,
  getHistoryShowsPage,
  SHOWS_PAGE_SIZE,
  type HistoryShowsPage,
} from "@/lib/historyShows";
import {
  decodeSeasonsCursor,
  encodeSeasonsCursor,
  enrichSeasonGroups,
  getHistorySeasonsPage,
  SEASONS_PAGE_SIZE,
  type HistorySeasonsPage,
} from "@/lib/historySeasons";
import type { StatWatch } from "@/lib/showStats";
import { isTimed } from "@/lib/watchDate";
import {
  enrichRecentSeasons,
  getRecentSeasons,
  pickRecentSeasons,
  RECENT_ROW_LIMIT,
  type RecentSeason,
} from "@/lib/recentWatches";
import {
  getWatching,
  watchingFrom,
  withSourceLogs,
  type WatchingResult,
} from "@/lib/watching";
import { watchingCutoffMs, watchlistAddsSinceMs } from "@/lib/watchingRank";
import { getStore, indexReadiness, noteIndexReadFailure, readyListStore, readyStore } from "./service";
import { withPopfeedHistory, withPopfeedNextUp } from "./withSources";
const POPFEED_PREFIX = "social.popfeed.";
import { popfeedFirstSnapshotPending, popfeedReadOn } from "@/lib/sources/read";
import { hiddenDids } from "@/lib/sources/popfeedIngest";
import { overlayFriendsNotes, overlayNotes } from "@/lib/atproto/privateNotes";
import { ownFriendsNotesFor } from "@/lib/friendsNotes/server";
import { privateNotesFor } from "@/lib/privateNotesIndex";
import type { RawRecord, Store } from "./store";
import { listFavorites } from "@/lib/atproto/favorites";
import { getRatingRecord } from "@/lib/atproto/ratings";
import { popfeedRatingsNow } from "@/lib/sources/read";
import type { SourcedRating } from "@/lib/sources/popfeed";
import { parseRatingRkey, ratingRkey, type Rating, type RatingSubject } from "@/lib/ratings";
import { ownListView, pdsPublicRecords, type OwnListView } from "@/lib/atproto/lists";
import {
  LIST_COLLECTION,
  toCustomListDetail,
  toCustomLists,
  type CustomList,
  type CustomListDetail,
  type ListMembership,
  type ListRecordIn,
  WATCHING_LIST_TYPE,
  WATCHLIST_LIST_TYPE,
} from "@/lib/lists";
import { customListOf, customListsOf, membershipsOf, type HomeRecords } from "@/lib/listHomes";
import type { OrderSource } from "@/lib/atproto/order";
import { maybeMoveLegacyFavorites } from "@/lib/favoritesSplit";
import { FAVORITE_KINDS, byOrder, favoriteKind, type Favorite, type FavoriteKind } from "@/lib/favorites";
import { isFilterActive, type HistoryFilter } from "@/lib/historyFilter";
import {
  asWatchRecord,
  bingeLevelsFor,
  cachedWatches,
  filteredEpisodesPage,
  isFilterableWatch,
  loadTitles,
  matchWatches,
  tagUsage,
  watchesOfMatchedSeasons,
  watchesOfMatchedShows,
  type FilterView,
} from "@/lib/historySearch";
import { readerLog } from "@/lib/config";
import { ensureShowMeta } from "@/lib/showMetaFill";
import { flagGroups, notedGroups } from "@/lib/historyNotesCore";
import { byCount, byRecency, type TagUse } from "@/lib/tags";

type Caller = Agent & { did: string };

// Index-path history cursors carry this prefix; anything else is a PDS
// listRecords cursor. The path that served page 1 serves every later page of
// that walk, so a walk never mixes the two orders.
const INDEX_CURSOR = "ix:";

function watchUri(did: string, rkey: string): string {
  return `at://${did}/${WATCH_COLLECTION}/${rkey}`;
}

function asWatchRecords(did: string, records: RawRecord[]) {
  // A Popfeed log, review or note merged into History (withPopfeedHistory) keeps its own uri.
  return records.flatMap(
    (r) =>
      toWatchRecord({
        uri:
          r.cid === "" && typeof r.value.$type === "string" && r.value.$type.startsWith(POPFEED_PREFIX)
            ? `at://${did}/${r.value.$type}/${r.rkey}`
            : watchUri(did, r.rkey),
        value: r.value,
      }) ?? [],
  );
}

// For continuing a walk the index started: the rows are still valid while a
// re-read runs or a stale mark waits for one (it can only be missing the
// newest changes), so only "has this account ever been fully indexed" counts.
function pagingStore(did: string): Store | null {
  try {
    const store = getStore();
    const account = store?.getAccount(did);
    return store && account?.backfillCompletedAt ? store : null;
  } catch (err) {
    noteIndexReadFailure(err);
    return null;
  }
}

// TVLOG_READER_LOG=1 logs which path answered each read (reader name and
// path only — never a DID or record contents). For measuring and checks.
const LOG_PATHS = readerLog();
function served<T>(reader: string, path: "index" | "pds", value: T): T {
  if (LOG_PATHS) console.info(`[readers] ${reader} ${path}`);
  return value;
}

// Every reader goes through this: answer from the index when a store was
// handed over, and if that answer throws for any reason, note it and answer
// from the PDS path instead — an unavailable index must never fail a page.
async function indexOrPds<T>(
  reader: string,
  store: Store | null,
  fromIndex: (store: Store) => T | Promise<T>,
  fromPds: () => Promise<T>,
): Promise<T> {
  if (store) {
    try {
      return served(reader, "index", await fromIndex(store));
    } catch (err) {
      noteIndexReadFailure(err);
    }
  }
  return served(reader, "pds", await fromPds());
}

/**
 * A /history Episodes page. Index: true watched order, keyset-paginated on
 * (watchedAt, rkey) — a backdated or imported watch is on the page its time
 * puts it, so rows never reorder after "Load more". PDS: getHistoryPage
 * (rkey order, re-sorted per page and on the client).
 */
export async function historyPage(
  agent: Caller,
  routing: RecordRouting,
  cursor?: string,
  filter?: HistoryFilter,
): Promise<HistoryPage> {
  const did = agent.did;
  if (filter && isFilterActive(filter)) {
    const { matched } = await filteredWatches(agent, routing, filter, "episodes");
    const page = filteredEpisodesPage(matched, HISTORY_PAGE_SIZE, cursor);
    return {
      entries: await historyEntries(page.watches.map((w) => asWatchRecord(did, w)), "as-given"),
      ...(page.cursor ? { cursor: page.cursor } : {}),
      ordered: true,
    };
  }
  const fromIndex = cursor?.startsWith(INDEX_CURSOR);
  const store = fromIndex ? pagingStore(did) : cursor ? null : readyStore(did, routing);
  if (fromIndex && !store) {
    // The index went away mid-walk (disabled, or a new process without it):
    // there is no PDS position for an index cursor, so restart the walk on
    // the PDS — the client de-duplicates rows it already has.
    return served("history", "pds", await getHistoryPage(agent, did, routing.diary));
  }
  if (!store) {
    return served("history", "pds", await getHistoryPage(agent, did, routing.diary, cursor));
  }
  // An index failure restarts the walk on the PDS (an index cursor has no PDS
  // position); the client de-duplicates rows it already has.
  return indexOrPds(
    "history",
    store,
    async (store) => {
      const page = withPopfeedHistory(store, did).watchRecordsPage(did, {
        limit: HISTORY_PAGE_SIZE,
        cursor: fromIndex ? cursor!.slice(INDEX_CURSOR.length) : null,
      });
      return {
        entries: await historyEntries(asWatchRecords(did, page.records), "as-given"),
        ...(page.cursor ? { cursor: INDEX_CURSOR + page.cursor } : {}),
        ordered: true,
      } as HistoryPage;
    },
    () => getHistoryPage(agent, did, routing.diary, fromIndex ? undefined : cursor),
  );
}

/**
 * A /history Shows page: every show with a TV episode watch, newest watch
 * first, with lifetime stats. Index: one grouped query for the page's shows
 * (keyset on the same cursor the watch-index path uses — the two orders are
 * the same definition, so a cursor from either works on both) and one for
 * their episodes' first watches; no diary scan, so no cold "counting" wait.
 * PDS: the in-memory watch index (built by a full diary scan when cold).
 */
export async function historyShowsPage(
  agent: Caller,
  routing: RecordRouting,
  cursor?: string,
  filter?: HistoryFilter,
): Promise<HistoryShowsPage> {
  const did = agent.did;
  if (filter && isFilterActive(filter)) {
    const { all, matched } = await filteredWatches(agent, routing, filter, "shows");
    return getHistoryShowsPage(watchesOfMatchedShows(all, matched), cursor);
  }
  const store = readyStore(did, routing);
  return indexOrPds(
    "shows",
    store,
    (store) => showsPageFromIndex(store, did, cursor),
    async () => getHistoryShowsPage(await getAllWatches(agent, did, routing.diary), cursor),
  );
}

export async function showsPageFromIndex(
  base: Store,
  did: string,
  cursor?: string,
): Promise<HistoryShowsPage> {
  const store = withPopfeedHistory(base, did);
  const after = cursor ? decodeShowsCursor(cursor) : null;
  const rows = store.showsByLastEpisodeWatch(did, {
    limit: SHOWS_PAGE_SIZE + 1,
    after: after
      ? { lastMs: Number.isFinite(after.last) ? after.last : null, tmdbId: after.tmdbId }
      : null,
  });
  const page = rows.slice(0, SHOWS_PAGE_SIZE);
  const watchesByShow = new Map<string, StatWatch[]>();
  for (const e of store.firstEpisodeWatches(did, page.map((r) => r.tmdbId))) {
    let list = watchesByShow.get(e.tmdbId);
    if (!list) watchesByShow.set(e.tmdbId, (list = []));
    list.push({
      season: e.season,
      episode: e.episode,
      // The first watch, or "" when it is undated — showStats counts it but
      // times nothing (nor a month- or year-precision one).
      watchedAt: e.firstMs === null ? "" : new Date(e.firstMs).toISOString(),
      ...(e.firstPrecision ? { watchedAtPrecision: e.firstPrecision } : {}),
    });
  }
  const shows = await enrichShowGroups(
    page.map((r) => ({
      tmdbId: r.tmdbId,
      lastIso: r.lastAt,
      ...(r.lastPrecision ? { lastPrecision: r.lastPrecision } : {}),
      watches: watchesByShow.get(String(r.tmdbId)) ?? [],
    })),
  );
  const last = page[page.length - 1];
  return {
    shows,
    ...(rows.length > SHOWS_PAGE_SIZE && last
      ? { cursor: encodeShowsCursor({ last: last.lastMs ?? -Infinity, tmdbId: last.tmdbId }) }
      : {}),
  };
}

/**
 * A /history Seasons page: one row per (show, season), newest watch first.
 * Index: one grouped keyset query + per-episode first watches for the page's
 * shows. PDS: the in-memory watch index, grouped the same way.
 */
export async function historySeasonsPage(
  agent: Caller,
  routing: RecordRouting,
  cursor?: string,
  filter?: HistoryFilter,
): Promise<HistorySeasonsPage> {
  const did = agent.did;
  if (filter && isFilterActive(filter)) {
    const { all, matched } = await filteredWatches(agent, routing, filter, "seasons");
    return getHistorySeasonsPage(watchesOfMatchedSeasons(all, matched), cursor);
  }
  const store = readyStore(did, routing);
  return indexOrPds(
    "seasons",
    store,
    (store) => seasonsPageFromIndex(store, did, cursor),
    async () => getHistorySeasonsPage(await getAllWatches(agent, did, routing.diary), cursor),
  );
}

export async function seasonsPageFromIndex(
  base: Store,
  did: string,
  cursor?: string,
): Promise<HistorySeasonsPage> {
  const store = withPopfeedHistory(base, did);
  const after = cursor ? decodeSeasonsCursor(cursor) : null;
  const rows = store.seasonsByLastEpisodeWatch(did, {
    limit: SEASONS_PAGE_SIZE + 1,
    after: after
      ? {
          lastMs: Number.isFinite(after.last) ? after.last : null,
          tmdbId: after.tmdbId,
          season: after.season,
        }
      : null,
  });
  const page = rows.slice(0, SEASONS_PAGE_SIZE);
  const watchesBySeason = new Map<string, StatWatch[]>();
  for (const e of store.firstEpisodeWatches(did, [...new Set(page.map((r) => r.tmdbId))])) {
    const key = `${e.tmdbId}:${e.season}`;
    let list = watchesBySeason.get(key);
    if (!list) watchesBySeason.set(key, (list = []));
    list.push({
      season: e.season,
      episode: e.episode,
      // The first watch, or "" when it is undated — showStats counts it but
      // times nothing (nor a month- or year-precision one).
      watchedAt: e.firstMs === null ? "" : new Date(e.firstMs).toISOString(),
      ...(e.firstPrecision ? { watchedAtPrecision: e.firstPrecision } : {}),
    });
  }
  const seasons = await enrichSeasonGroups(
    page.map((r) => ({
      tmdbId: r.tmdbId,
      season: r.season,
      lastIso: r.lastAt,
      ...(r.lastPrecision ? { lastPrecision: r.lastPrecision } : {}),
      watches: watchesBySeason.get(`${r.tmdbId}:${r.season}`) ?? [],
    })),
  );
  const last = page[page.length - 1];
  return {
    seasons,
    ...(rows.length > SEASONS_PAGE_SIZE && last
      ? {
          cursor: encodeSeasonsCursor({
            last: last.lastMs ?? -Infinity,
            tmdbId: last.tmdbId,
            season: last.season,
          }),
        }
      : {}),
  };
}

/**
 * Every TV episode watch of the caller, for /history's search and filters
 * (src/lib/historySearch.ts), with private notes laid over. Index: the
 * watches table's light rows (store.episodeWatchFacts), kept in memory until
 * the account's next write (`key`: the store's change generation). PDS: the
 * in-memory watch index (a full diary scan when cold; key null, not cached
 * here as that array changes in place).
 */
export async function historyFilterWatches(
  agent: Caller,
  routing: RecordRouting,
): Promise<{ watches: EpisodeWatch[]; key: string | null }> {
  const base = await episodeWatchFacts(agent, routing);
  return { watches: await withPrivateNotes(agent, routing, base.watches.filter(isFilterableWatch)), key: base.key };
}

/**
 * historyFilterWatches without the note overlays: every TV episode watch
 * with its public note only (watches.note). /profile/notes lays the other
 * homes over it itself, a page at a time (src/lib/ownNotes.ts).
 */
export async function episodeWatchFacts(
  agent: Caller,
  routing: RecordRouting,
): Promise<{ watches: EpisodeWatch[]; key: string | null }> {
  const did = agent.did;
  const store = readyStore(did, routing);
  const base = await indexOrPds<{ watches: EpisodeWatch[]; key: string | null }>(
    "history-filter",
    store,
    (store) => factsFromIndex(store, did),
    async () => ({ watches: [...(await getAllWatches(agent, did, routing.diary))], key: null }),
  );
  return base;
}

/**
 * `did`'s TV episode watches from the index's light rows, each with its
 * PUBLIC note only (watches.note: the log record's own note), kept in memory
 * until the account's next write (`key`). Shared by the owner's history
 * (which lays its private and friends-only notes over copies) and someone
 * else's (which never does): the cached rows themselves are never changed.
 */
function factsFromIndex(store: Store, did: string): { watches: EpisodeWatch[]; key: string } {
  const key = `g${store.changeGeneration(did)}`;
  const watches = cachedWatches(did, key, () =>
    withPopfeedHistory(store, did).episodeWatchFacts(did).map((r) => ({
      rkey: r.rkey,
      tmdbId: r.tmdbId,
      season: r.season,
      episode: r.episode,
      watchedAt: r.watchedAt,
      ...(r.watchedAtPrecision ? { watchedAtPrecision: r.watchedAtPrecision } : {}),
      ...(r.note && r.note.trim() ? { note: r.note } : {}),
      ...(r.tags.length > 0 ? { tags: r.tags.filter((t) => t !== "") } : {}),
    })),
  );
  return { watches, key };
}

/** `watches` (one account's, `did`) that pass `filter` on `view` (see matchWatches). */
async function matchFiltered(
  did: string,
  watches: EpisodeWatch[],
  key: string | null,
  filter: HistoryFilter,
  view: FilterView,
): Promise<{ all: EpisodeWatch[]; matched: EpisodeWatch[] }> {
  const [titles, binge, genreShows] = await Promise.all([
    filter.q ? loadTitles(watches) : undefined,
    filter.binge ? bingeLevelsFor(did, key, watches) : undefined,
    filter.genres.length > 0 ? genreShowsFor(did, filter.genres) : undefined,
  ]);
  const ratings = filter.rating !== null ? ratingValuesFor(did) : undefined;
  const favorites = filter.liked ? favoriteKeysFor(did) : undefined;
  return { all: watches, matched: matchWatches(watches, filter, { titles, binge, genreShows, ratings, favorites }, view) };
}

/**
 * `did`'s favorites as record keys ("<id>", "<id>-s<n>", "<id>-s<n>e<m>"):
 * History's Liked filter and row hearts. The appview's favorites table, once
 * it holds the account's favorites (favoritesIndexedAt); none otherwise. No
 * PDS read.
 */
export function favoriteKeysFor(did: string): Set<string> {
  const store = getStore();
  try {
    if (!store || store.getAccount(did)?.favoritesIndexedAt == null) return new Set();
    return new Set(store.favorites(did).map((f) => f.rkey));
  } catch (err) {
    noteIndexReadFailure(err);
    return new Set();
  }
}

/** Whether the index holds `did`'s favorites (the sheet offers Liked only then). */
export function favoritesIndexed(did: string): boolean {
  try {
    return getStore()?.getAccount(did)?.favoritesIndexedAt != null;
  } catch (err) {
    noteIndexReadFailure(err);
    return false;
  }
}

/**
 * `did`'s ratings (key -> 1-10) for History's rating filter: one range of
 * the appview's ratings table, once it holds the account's ratings
 * (ratingsIndexedAt). No PDS read: without the index, none (nothing passes
 * the filter; the sheet only offers it when ratingsIndexed says yes).
 */
export function ratingValuesFor(did: string): Map<string, number> {
  const store = getStore();
  try {
    if (!store) return new Map();
    const own = store.getAccount(did)?.ratingsIndexedAt == null ? new Map<string, number>() : store.ratingValues(did);
    // Their Popfeed show and season ratings where tvlog has none (same 1-10 scale; 0 is none).
    if (!popfeedReadOn() || hiddenDids().has(did)) return own;
    const pf = store.popfeedRatingValues(did);
    if (pf.size === 0) return own;
    const out = new Map(pf);
    for (const [k, v] of own) out.set(k, v);
    return out;
  } catch (err) {
    noteIndexReadFailure(err);
    return new Map();
  }
}

/** Whether the index holds `did`'s ratings (History's sheet offers the Rating filter only then). */
export function ratingsIndexed(did: string): boolean {
  try {
    return getStore()?.getAccount(did)?.ratingsIndexedAt != null;
  } catch (err) {
    noteIndexReadFailure(err);
    return false;
  }
}

/**
 * The account's shows carrying every genre in `genres` (AND): one query of
 * the appview's show_genres, after making sure its shows have metadata
 * (ensureShowMeta: bounded, on demand). No appview: none.
 */
async function genreShowsFor(did: string, genres: readonly string[]): Promise<Set<string>> {
  const store = getStore();
  if (!store) return new Set();
  try {
    await ensureShowMeta(store, did);
    return store.showsWithGenres(did, genres);
  } catch (err) {
    noteIndexReadFailure(err);
    return new Set();
  }
}

/**
 * `did`'s genres for the filter (most of their shows first), with counts of
 * their shows: the same index, own history or someone else's (the caller
 * decides whose may be asked). Null without an appview.
 */
export async function historyGenres(
  did: string,
): Promise<{ genres: { genre: string; name: string; shows: number }[]; names: Record<string, string> } | null> {
  const store = getStore();
  if (!store) return null;
  try {
    await ensureShowMeta(store, did);
    // `names`: every genre the index can name, for a chosen one (a URL's) with no shows here.
    return { genres: store.genreCounts(did), names: store.genreNames() };
  } catch (err) {
    noteIndexReadFailure(err);
    return null;
  }
}

/** The caller's logs that pass `filter` on `view` (see matchWatches). */
async function filteredWatches(
  agent: Caller,
  routing: RecordRouting,
  filter: HistoryFilter,
  view: FilterView,
): Promise<{ all: EpisodeWatch[]; matched: EpisodeWatch[] }> {
  const { watches, key } = await historyFilterWatches(agent, routing);
  return matchFiltered(agent.did, watches, key, filter, view);
}

// --- someone else's history (read-only, public only) ----------------------------------

/**
 * The index, when it may answer someone else's (`did`'s) history: the
 * account is held with its diary in its public repo, and the index is ready
 * for it (`continuing` an index walk already begun: fully read once is
 * enough, as for the owner's paging). Null otherwise: their page then shows
 * only a plain Episodes list read live from their repo (src/lib/social/person.ts).
 */
export function publicHistoryStore(did: string, continuing = false): Store | null {
  try {
    const store = getStore();
    const acct = store?.getAccount(did);
    // Someone never signed in here whose Popfeed logs, ratings or notes the
    // index holds: their History is those (withPopfeedHistory; they have no
    // tvlog diary here to wait for).
    if (store && !acct && popfeedReadOn() && !hiddenDids().has(did) && store.hasPopfeedHistory(did)) return store;
    if (!store || !acct || acct.routing !== "public") return null;
    if (continuing) return acct.backfillCompletedAt ? store : null;
    return indexReadiness(did).ready ? store : null;
  } catch (err) {
    noteIndexReadFailure(err);
    return null;
  }
}

/** Their filterable watches: public notes only, never an overlay. */
function publicFacts(store: Store, did: string): { watches: EpisodeWatch[]; key: string } {
  const { watches, key } = factsFromIndex(store, did);
  return { watches: watches.filter(isFilterableWatch), key };
}

/**
 * One Episodes page of someone else's history from the index (as
 * historyPage, without the caller's note overlays: hasNote is the log's own
 * public note). `cursor`: "ix:…" (unfiltered) or a filtered walk's "<ms>:<rkey>".
 */
export async function publicHistoryPage(
  store: Store,
  did: string,
  cursor?: string,
  filter?: HistoryFilter,
): Promise<HistoryPage> {
  if (filter && isFilterActive(filter)) {
    const { watches, key } = publicFacts(store, did);
    const { matched } = await matchFiltered(did, watches, key, filter, "episodes");
    const page = filteredEpisodesPage(matched, HISTORY_PAGE_SIZE, cursor);
    return {
      entries: await historyEntries(page.watches.map((w) => asWatchRecord(did, w)), "as-given"),
      ...(page.cursor ? { cursor: page.cursor } : {}),
      ordered: true,
    };
  }
  const page = withPopfeedHistory(store, did).watchRecordsPage(did, {
    limit: HISTORY_PAGE_SIZE,
    cursor: cursor?.startsWith(INDEX_CURSOR) ? cursor.slice(INDEX_CURSOR.length) : null,
  });
  return {
    entries: await historyEntries(asWatchRecords(did, page.records), "as-given"),
    ...(page.cursor ? { cursor: INDEX_CURSOR + page.cursor } : {}),
    ordered: true,
  };
}

/** Shows / Seasons groups holding a log with a PUBLIC note (nothing else is read). */
function publicNotedGroups(store: Store, did: string): Set<string> {
  return notedGroups(publicFacts(store, did).watches, new Set());
}

/** A Shows page of someone else's history from the index (as historyShowsPage), public notes only. */
export async function publicShowsPage(
  store: Store,
  did: string,
  cursor?: string,
  filter?: HistoryFilter,
): Promise<HistoryShowsPage> {
  let page: HistoryShowsPage;
  if (filter && isFilterActive(filter)) {
    const { watches, key } = publicFacts(store, did);
    const { all, matched } = await matchFiltered(did, watches, key, filter, "shows");
    page = await getHistoryShowsPage(watchesOfMatchedShows(all, matched), cursor);
  } else {
    page = await showsPageFromIndex(store, did, cursor);
  }
  return page.shows.length === 0 ? page : { ...page, shows: flagGroups(page.shows, publicNotedGroups(store, did)) };
}

/** A Seasons page of someone else's history from the index (as historySeasonsPage), public notes only. */
export async function publicSeasonsPage(
  store: Store,
  did: string,
  cursor?: string,
  filter?: HistoryFilter,
): Promise<HistorySeasonsPage> {
  let page: HistorySeasonsPage;
  if (filter && isFilterActive(filter)) {
    const { watches, key } = publicFacts(store, did);
    const { all, matched } = await matchFiltered(did, watches, key, filter, "seasons");
    page = await getHistorySeasonsPage(watchesOfMatchedSeasons(all, matched), cursor);
  } else {
    page = await seasonsPageFromIndex(store, did, cursor);
  }
  return page.seasons.length === 0 ? page : { ...page, seasons: flagGroups(page.seasons, publicNotedGroups(store, did)) };
}

/** Their tag filter's choices: the tags on their public logs, most used first. */
export function publicHistoryTags(store: Store, did: string): { tag: string; count: number }[] {
  return byCount(tagUsage(publicFacts(store, did).watches)).map(({ tag, count }) => ({ tag, count }));
}

/**
 * The caller's own tags with their use (src/lib/tags.ts), over the watches
 * /history's filters match: the one source of the tag filter's choices
 * (historyTags) and the log sheet's suggestions (GET /api/tags).
 */
export async function ownTags(agent: Caller, routing: RecordRouting): Promise<TagUse[]> {
  return tagUsage((await historyFilterWatches(agent, routing)).watches);
}

/** /history's tag filter choices: the caller's tags, most used first. */
export async function historyTags(
  agent: Caller,
  routing: RecordRouting,
): Promise<{ tag: string; count: number }[]> {
  return byCount(await ownTags(agent, routing)).map(({ tag, count }) => ({ tag, count }));
}

/** The log sheet's tag suggestions: the caller's tags, most recently used first. */
export async function suggestedTags(agent: Caller, routing: RecordRouting): Promise<string[]> {
  return byRecency(await ownTags(agent, routing)).map((u) => u.tag);
}

/**
 * The profile's "Recently watched" seasons. Index: the newest episode watches
 * in true watched order across the WHOLE diary, read lazily until `limit`
 * distinct seasons are found. PDS: getRecentSeasons, which only sees the
 * newest 100 records by rkey (so an old-rkey watch with a recent time, or a
 * recent one beyond the window, could be missed).
 */
export async function recentSeasons(
  agent: Caller,
  routing: RecordRouting,
  limit = RECENT_ROW_LIMIT,
): Promise<RecentSeason[]> {
  const did = agent.did;
  const store = readyStore(did, routing);
  return indexOrPds(
    "recent",
    store,
    (store) => enrichRecentSeasons(recentSeasonKeysFromIndex(store, did, limit)),
    () => getRecentSeasons(agent, did, routing.diary, limit),
  );
}

export function recentSeasonKeysFromIndex(store: Store, did: string, limit: number) {
  return pickRecentSeasons(episodeWatchesForCards(withPopfeedHistory(store, did), did), limit);
}

// isEpisodeWatch's rule (records.ts / recentWatches.ts) over the index's
// TV episode rows: a time (exact or to the day; isTimed), and a positive
// integer TMDB id.
function* episodeWatchesForCards(store: Store, did: string) {
  for (const w of store.episodeWatchesByTime(did)) {
    const id = Number(w.tmdbId);
    const when = { watchedAt: w.watchedAt, watchedAtPrecision: w.watchedAtPrecision ?? undefined };
    if (!isTimed(when) || !Number.isInteger(id) || id <= 0) continue;
    yield { tmdbId: w.tmdbId, season: w.season, episode: w.episode, ...when };
  }
}

/**
 * The account's listItem for a show (list state + watched episodes), for the
 * show/season/episode pages. Index: the stored copies of that show's
 * listItems, picked and shaped by the same code as the scan
 * (pickShowItem/toShowListItem). PDS: getShowListItem (the merged scan:
 * tvlog's own item, else the account's Popfeed one, src/lib/sources).
 * List readiness (readyListStore) without a routing check: listItems live in the
 * public repo under either routing (and spaces accounts aren't served).
 */
export async function showListItem(agent: Caller, tmdbId: number): Promise<ShowListItem | null> {
  const did = agent.did;
  const store = readyListStore(did);
  return indexOrPds(
    "show-state",
    store,
    (store) => showListItemFromIndex(store, did, tmdbId),
    () => getShowListItem(agent, did, tmdbId),
  );
}

/**
 * The account's favorites (at.stim.tv.favorite), newest first. Index: the
 * favorites table, once a re-read that included the collection has completed
 * for this account (favoritesIndexedAt; accounts indexed before schema v6
 * have none until then). PDS: a listRecords walk of the collection (a page or
 * two; favorites are few). Readiness without a routing check: favorites live
 * in the public repo under either routing (and spaces accounts aren't served).
 */
export async function favorites(agent: Caller): Promise<Favorite[]> {
  const did = agent.did;
  const store = favoritesStore(did);
  maybeMoveLegacyFavorites(agent, did);
  return indexOrPds(
    "favorites",
    store,
    (store) => store.favorites(did),
    () => listFavorites(agent, did),
  );
}

/**
 * The account's own rating of one subject (a show or a season), or null.
 * Index: the ratings table, once a re-read that included at.stim.tv.rating
 * has completed for the account (ratingsIndexedAt). PDS: one getRecord at
 * the subject's key (the key is the subject). Public repo under either
 * routing, like favorites.
 */
export async function ownRating(agent: Caller, subject: RatingSubject): Promise<Rating | SourcedRating | null> {
  const did = agent.did;
  const store = ratingsStore(did);
  const own = await indexOrPds(
    "rating",
    store,
    (store) => store.ratingOf(did, ratingRkey(subject)),
    async () => (await getRatingRecord(agent, did, subject))?.rating ?? null,
  );
  if (own || subject.episode !== null) return own;
  // None in tvlog: the account's Popfeed review of it, from its stored
  // snapshot (src/lib/sources; no network). tvlog's own always wins.
  return popfeedRatingsNow(did).get(ratingRkey(subject)) ?? null;
}

/** The store when it holds `did`'s ratings (ratingsIndexedAt), else null. */
function ratingsStore(did: string): Store | null {
  const store = readyStore(did);
  try {
    if (store && store.getAccount(did)?.ratingsIndexedAt == null) return null;
  } catch (err) {
    noteIndexReadFailure(err);
    return null;
  }
  return store;
}

/** The store when it holds `did`'s favorites (favoritesIndexedAt), else null. */
function favoritesStore(did: string): Store | null {
  const store = readyStore(did);
  try {
    if (store && store.getAccount(did)?.favoritesIndexedAt == null) return null;
  } catch (err) {
    noteIndexReadFailure(err);
    return null;
  }
  return store;
}

/**
 * The order route's source when the index holds the account's favorites:
 * that kind's order and the stored record values (null: read the PDS).
 */
export function indexedFavoriteOrder(did: string, kind: FavoriteKind): OrderSource | null {
  const store = favoritesStore(did);
  if (!store) return null;
  try {
    const favs = store.favorites(did, { kind });
    const collectionOf = new Map(favs.map((f) => [f.rkey, f.collection]));
    return {
      entries: favs.map((f) => ({ key: f.rkey, position: f.position })),
      value: (rkey) => store.recordValue(did, collectionOf.get(rkey) ?? "", rkey)?.value ?? null,
      collectionOf: (rkey) => collectionOf.get(rkey) ?? "",
    };
  } catch (err) {
    noteIndexReadFailure(err);
    return null;
  }
}

export interface FavoriteSection {
  kind: FavoriteKind;
  // The first `limit` of this kind, in the user's order.
  items: Favorite[];
  total: number;
}

/**
 * The account's favorites by kind (the favorites page's Shows / Seasons /
 * Episodes and the profile's row of shows), each in its own order, only the
 * first `limits[kind]` of each (absent: none read). Index: one small range
 * of favorites_by_kind per kind plus the counts, however many favorites
 * there are. PDS (before the index has the account): the whole walk, cut.
 */
export async function favoriteSections(
  agent: Caller,
  limits: Partial<Record<FavoriteKind, number>>,
): Promise<Record<FavoriteKind, FavoriteSection>> {
  const did = agent.did;
  const store = favoritesStore(did);
  maybeMoveLegacyFavorites(agent, did);
  return indexOrPds(
    "favorites",
    store,
    (store) => {
      const counts = store.favoriteCounts(did);
      const out = {} as Record<FavoriteKind, FavoriteSection>;
      for (const kind of FAVORITE_KINDS) {
        const limit = limits[kind] ?? 0;
        out[kind] = { kind, items: limit > 0 ? store.favorites(did, { kind, limit }) : [], total: counts[kind] };
      }
      return out;
    },
    async () => sectionsOf(await listFavorites(agent, did), limits),
  );
}

/** Favorites (any order) cut into per-kind sections (pure; the PDS paths). */
export function sectionsOf(
  all: readonly Favorite[],
  limits: Partial<Record<FavoriteKind, number>>,
): Record<FavoriteKind, FavoriteSection> {
  const out = {} as Record<FavoriteKind, FavoriteSection>;
  for (const kind of FAVORITE_KINDS) {
    const of = all.filter((f) => favoriteKind(f) === kind).sort(byOrder);
    out[kind] = { kind, items: of.slice(0, limits[kind] ?? 0), total: of.length };
  }
  return out;
}

export function showListItemFromIndex(store: Store, did: string, tmdbId: number): ShowListItem | null {
  const item = pickShowItem(store.listItemRecords(did, { tmdbId }), tmdbId);
  return item
    ? toShowListItem({ uri: `at://${did}/${LIST_ITEM_COLLECTION}/${item.rkey}`, cid: item.cid, value: item.value })
    : null;
}

/**
 * One show's TV episode watches (notes, first-watched dates), in episode
 * order. Index: that show's stored diary records through the watch index's
 * own toEpisodeWatch + order. PDS: the in-memory watch index (a full diary
 * scan when cold).
 */
export async function showDiaryWatches(
  agent: Caller,
  routing: RecordRouting,
  tmdbId: number,
): Promise<EpisodeWatch[]> {
  const did = agent.did;
  const store = readyStore(did, routing);
  const watches = await indexOrPds(
    "show-diary",
    store,
    (store) => showDiaryWatchesFromIndex(store, did, tmdbId),
    () => getShowWatches(agent, did, routing.diary, tmdbId),
  );
  return withPrivateNotes(agent, routing, watches);
}

/**
 * The caller's private notes (at.stim.tv.note in their diary space) laid
 * over their own logs by rkey, when routing says this session can read them.
 * The notes come from ./privateNotesIndex (the appview's private_notes table,
 * or memory), never from watches.note. Without a readable space the logs come
 * back as they are; a failed read leaves the notes out, never fails the page.
 */
export async function withPrivateNotes<T extends { rkey: string; note?: string }>(
  agent: Caller,
  routing: RecordRouting,
  items: T[],
): Promise<(T & { notePrivate?: boolean; noteFriends?: boolean })[]> {
  if (items.length === 0 || routing.diary.kind !== "publicRepo") return items;
  // Friends-only notes first (the owner's own friends space, text held in
  // memory only: src/lib/friendsNotes/server.ts), then private ones over
  // them: a note in both shows as private.
  const friends =
    routing.notes.friends?.access === "ok"
      ? overlayFriendsNotes(items, await ownFriendsNotesFor(agent, agent.did))
      : items;
  const space = routing.notes.spaceUri;
  if (!space) return friends;
  return overlayNotes(friends, await privateNotesFor(agent, agent.did, space)).map((w) =>
    w.notePrivate && (w as { noteFriends?: boolean }).noteFriends ? { ...w, noteFriends: false } : w,
  );
}

/**
 * The episodes of a show the caller has logged ("<season>-<episode>"), from
 * the index only (one show's stored logs, no diary scan); null when the
 * index isn't ready for this account. The catch-up route counts these as
 * watched beside the shelf item, so a backfill whose shelf update failed is
 * never logged twice.
 */
export function loggedEpisodesFromIndex(did: string, routing: RecordRouting, tmdbId: number): Set<string> | null {
  const store = readyStore(did, routing);
  if (!store) return null;
  try {
    const out = new Set<string>();
    for (const r of store.watchRecordsForShow(did, tmdbId)) {
      const v = r.value as { season?: unknown; episode?: unknown };
      if (Number.isInteger(v.season) && Number.isInteger(v.episode)) out.add(`${v.season}-${v.episode}`);
    }
    return out;
  } catch {
    return null;
  }
}

export function showDiaryWatchesFromIndex(store: Store, did: string, tmdbId: number): EpisodeWatch[] {
  const out: EpisodeWatch[] = [];
  // Newest rkey first, as a cold-built watch index holds them, so ties in
  // the stable sort below fall the same way.
  for (const r of store.watchRecordsForShow(did, tmdbId)) {
    const w = toEpisodeWatch(r.rkey, r.value);
    if (w) out.push(w);
  }
  return out.sort(byEpisodeThenWatched);
}

/**
 * The home's Watching grid. Index: the stored currently-watching listItems,
 * and watchlist items with watched episodes (in listRecords order) and each TV show's newest dated watch within the
 * staleness window (store.lastDatedTvWatchesSince, over the whole history —
 * no window a binge could fill). PDS: getWatching (the 60 s listItem cache /
 * a ~7-page scan, plus WATCHING_PDS_PAGES diary pages by rkey).
 *
 * Both also return knownTmdbIds for the Discover row, from what they already
 * read: index, store.knownTvIds (every logged or listed show); PDS, every
 * shelf in the same listItem scan plus the diary pages above. And the
 * empty Next up line's hasLogs / hasWatchlist, from the same reads.
 */
export async function watching(agent: Caller, routing: RecordRouting): Promise<WatchingResult> {
  const did = agent.did;
  // With the account's own dated Popfeed episode logs in the recency read
  // (withPopfeedNextUp; the store's own reads when it has none).
  const ready = readyListStore(did, routing);
  const store = ready && withPopfeedNextUp(ready, did);
  return indexOrPds(
    "watching",
    store,
    (store) => {
      const now = Date.now();
      const { items, lastWatched, recentAdds, olderLastWatched, watchlistTmdbIds } = watchingInputsFromIndex(store, did, now);
      const knownTmdbIds = store
        .knownTvIds(did)
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0);
      const flags = store.homeFlags(did);
      // The account's dated Popfeed episode logs as watched episodes (one
      // index-only scan; none for an account without such logs).
      const logged = popfeedReadOn() ? store.popfeedLoggedEpisodes(did) : [];
      const all = withSourceLogs(items, logged, new Set(knownTmdbIds), lastWatched, watchingCutoffMs(now));
      return watchingFrom(all, lastWatched, now, recentAdds, olderLastWatched).then((r) => ({
        ...r,
        knownTmdbIds,
        ...flags,
        watchlistTmdbIds,
      }));
    },
    () => {
      const pf = popfeedRecencyForPds(did);
      return getWatching(agent, did, routing.diary, pf, pf ? () => getStore()?.popfeedLoggedEpisodes(did) ?? [] : null);
    },
  );
}

/**
 * Whether the home should show Next up as loading and refresh itself once:
 * the account's first Popfeed snapshot is being built and it has Popfeed
 * records (src/lib/sources/read.ts popfeedFirstSnapshotPending; the cheap
 * signal from here: its Popfeed logs, reviews or notes in the index, one
 * LIMIT 1 probe, asked only while such a build runs). Never throws.
 */
export function popfeedHomePending(did: string): boolean {
  return popfeedFirstSnapshotPending(did, () => {
    try {
      return getStore()?.hasPopfeedHistory(did) ?? false;
    } catch {
      return false;
    }
  });
}

/**
 * The PDS path's share of withPopfeedNextUp: the account's dated Popfeed
 * episode logs from the index (ingested for every account, so there before
 * its own tvlog index is ready), as "newest dated watch per show" since a
 * cutoff; null when Popfeed is off, there is no index, or the account has
 * none (the PDS path is then what it always was).
 */
function popfeedRecencyForPds(did: string): ((sinceMs: number) => Map<number, number>) | null {
  try {
    const store = getStore();
    if (!store || !popfeedReadOn() || !store.hasPopfeedEpisodeLogs(did)) return null;
    return (sinceMs) => {
      const out = new Map<number, number>();
      try {
        for (const r of store.popfeedLastEpisodeLogsSince(did, sinceMs)) {
          const id = Number(r.tmdbId);
          if (Number.isInteger(id) && id > 0) out.set(id, r.lastMs);
        }
      } catch (err) {
        noteIndexReadFailure(err);
      }
      return out;
    };
  } catch (err) {
    noteIndexReadFailure(err);
    return null;
  }
}

export function watchingInputsFromIndex(store: Store, did: string, nowMs: number = Date.now()) {
  const lastWatchedSince = (sinceMs: number) => {
    const out = new Map<number, number>();
    for (const r of store.lastDatedTvWatchesSince(did, sinceMs)) {
      const id = Number(r.tmdbId);
      if (Number.isInteger(id) && id > 0) out.set(id, r.lastMs);
    }
    return out;
  };
  const lastWatched = lastWatchedSince(watchingCutoffMs(nowMs));
  // Currently Watching plus the watchlist (a watchlisted show with watched
  // episodes is in progress too: toCurrentlyWatching picks), merged back
  // into listRecords order (newest rkey first) as the PDS scan meets them.
  const watchlist = store.listItemRecords(did, { listType: WATCHLIST_LIST_TYPE });
  const items = [...store.listItemRecords(did, { listType: WATCHING_LIST_TYPE }), ...watchlist].sort((a, b) =>
    a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0,
  );
  // Recent watchlist adds come from the same rows: no extra query.
  return {
    items: toCurrentlyWatching(items),
    lastWatched,
    recentAdds: toRecentWatchlistAdds(watchlist, watchlistAddsSinceMs(nowMs)),
    // Next up's floor only (fewer than four cards): the same query over the
    // whole history, run only then.
    olderLastWatched: () => lastWatchedSince(0),
    // Discover's season card: which shows are on the watchlist (same rows).
    watchlistTmdbIds: shelvedTvIds(watchlist),
  };
}

/**
 * /watchlist and the profile's Watchlist row. Index (public watchlist only):
 * the stored tv_show_watchlist listItems through listWatchlist's own
 * transform. PDS: listWatchlist — always for a shared (space) watchlist,
 * whose other members' entries aren't indexed.
 */
export async function watchlist(agent: Caller, routing: RecordRouting): Promise<WatchlistShow[]> {
  const did = agent.did;
  const store = routing.watchlist.mode === "public" ? readyListStore(did, routing) : null;
  return indexOrPds(
    "watchlist",
    store,
    (store) => watchlistFromIndex(store, did),
    () => listWatchlist(agent, did, routing.watchlist),
  );
}

export function watchlistFromIndex(store: Store, did: string): WatchlistShow[] {
  return toWatchlistShows(store.listItemRecords(did, { listType: WATCHLIST_LIST_TYPE }));
}

/** For /api/appview/status: the caller's readiness, as the readers see it. */
export function readinessFor(did: string, routing: RecordRouting) {
  return indexReadiness(did, routing);
}

// --- custom lists (src/lib/lists.ts, src/lib/listHomes.ts) ----------------------
// The PUBLIC home is read from the index (readiness without a routing check,
// like showListItem: public lists live in the public repo under either
// routing) or the PDS. The owner's Friends and Private lists come from their
// spaces, read with their own session and kept in memory only
// (src/lib/ownLists.ts); they never touch the index.

function listIn(did: string, collection: string, records: RawRecord[]): ListRecordIn[] {
  return records.map((r) => ({ uri: `at://${did}/${collection}/${r.rkey}`, value: r.value }));
}

function publicHomeFromIndex(store: Store, did: string): HomeRecords {
  return {
    home: "public",
    lists: listIn(did, LIST_COLLECTION, store.listRecordsRaw(did)),
    items: listIn(did, LIST_ITEM_COLLECTION, store.customListItemRecords(did)),
  };
}

/** The caller's lists in every home (see the section header). */
async function ownLists(agent: Caller, reader: string): Promise<OwnListView> {
  const did = agent.did;
  const pub = await indexOrPds(
    reader,
    readyListStore(did),
    (store) => publicHomeFromIndex(store, did),
    () => pdsPublicRecords(agent, did),
  );
  return ownListView(agent, did, pub);
}

/**
 * The account's custom lists in every home (name, count, the tile's
 * posters, home), by name.
 */
export async function customLists(agent: Caller): Promise<CustomList[]> {
  return customListsOf((await ownLists(agent, "lists")).resolved);
}

/** Someone's PUBLIC custom lists from the index (other people's profiles: src/lib/social/person.ts). */
export function customListsFromIndex(store: Store, did: string): CustomList[] {
  const pub = publicHomeFromIndex(store, did);
  return toCustomLists(pub.lists, pub.items);
}

/** Someone's PUBLIC list from the index, or null. */
export function customListFromIndex(store: Store, did: string, rkey: string): CustomListDetail | null {
  const list = store.listRecordsRaw(did).find((r) => r.rkey === rkey);
  if (!list) return null;
  const uri = `at://${did}/${LIST_COLLECTION}/${rkey}`;
  return toCustomListDetail(
    { uri, value: list.value },
    listIn(did, LIST_ITEM_COLLECTION, store.customListItemRecords(did, uri)),
  );
}

/** One of the caller's custom lists (any home) with its shows, or null. */
export async function customList(agent: Caller, rkey: string): Promise<CustomListDetail | null> {
  return customListOf((await ownLists(agent, "list")).resolved, rkey);
}

/** For the add-to-list sheet: every custom list (any home) and whether the show is on it. */
export async function listMemberships(agent: Caller, tmdbId: number): Promise<ListMembership[]> {
  return membershipsOf((await ownLists(agent, "list-memberships")).resolved, tmdbId);
}

// --- search (src/app/api/search/mine) -----------------------------------------

/** The viewer's relation to a show, for search rows. */
export type SearchShowState = "watching" | "watched" | "watchlist";

/**
 * Every show the account has a relation to, for search's rows: on the
 * Watching list → "watching"; else on the watchlist → "watchlist" (also when
 * some episodes are logged); else logged (any watch) or rated → "watched"; plus a show's stars (1-10) when rated. INDEX
 * ONLY: an account the index can't vouch for yet (or a private diary's
 * watches) gets fewer marks, never a PDS scan, so search opens fast. A few
 * index-only queries (list items by type, distinct watched shows, ratings).
 */
export function searchShowStates(
  did: string,
  routing: RecordRouting,
): { tmdbId: number; state: SearchShowState; rating: number | null }[] {
  const out = new Map<number, { tmdbId: number; state: SearchShowState; rating: number | null }>();
  try {
    const lists = readyListStore(did, routing);
    const watches = readyStore(did, routing);
    if (watches) {
      for (const r of watches.showsByLastEpisodeWatch(did, { limit: 5000 })) {
        out.set(r.tmdbId, { tmdbId: r.tmdbId, state: "watched", rating: null });
      }
    }
    if (lists) {
      for (const id of shelvedTvIds(lists.listItemRecords(did, { listType: WATCHLIST_LIST_TYPE }))) {
        out.set(id, { tmdbId: id, state: "watchlist", rating: null });
      }
    }
    if (lists) {
      for (const id of shelvedTvIds(lists.listItemRecords(did, { listType: WATCHING_LIST_TYPE }))) {
        out.set(id, { tmdbId: id, state: "watching", rating: null });
      }
    }
    for (const [rkey, stars] of ratingValuesFor(did)) {
      const subject = parseRatingRkey(rkey);
      if (!subject || subject.season !== null) continue;
      const e = out.get(subject.tmdbId);
      if (e) e.rating = stars;
      else out.set(subject.tmdbId, { tmdbId: subject.tmdbId, state: "watched", rating: stars });
    }
  } catch (err) {
    noteIndexReadFailure(err);
  }
  return [...out.values()];
}
