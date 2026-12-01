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
  listWatchesWindow,
  listWatchlist,
  LIST_ITEM_COLLECTION,
  newestWatches,
  toCurrentlyWatching,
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
import type { StatWatch } from "@/lib/showStats";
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
  WATCHING_RECENT_LIMIT,
  type WatchingResult,
} from "@/lib/watching";
import { getStore, indexReadiness, readyStore } from "./service";
import type { RawRecord, Store } from "./store";

type Caller = Agent & { did: string };

// Index-path history cursors carry this prefix; anything else is a PDS
// listRecords cursor. The path that served page 1 serves every later page of
// that walk, so a walk never mixes the two orders.
const INDEX_CURSOR = "ix:";

function watchUri(did: string, rkey: string): string {
  return `at://${did}/${WATCH_COLLECTION}/${rkey}`;
}

function asWatchRecords(did: string, records: RawRecord[]) {
  return records.map((r) => toWatchRecord({ uri: watchUri(did, r.rkey), value: r.value }));
}

// For continuing a walk the index started: the rows are still valid while a
// re-read runs or a stale mark waits for one (it can only be missing the
// newest changes), so only "has this account ever been fully indexed" counts.
function pagingStore(did: string): Store | null {
  const store = getStore();
  const account = store?.getAccount(did);
  return store && account?.backfillCompletedAt ? store : null;
}

// TVLOG_READER_LOG=1 logs which path answered each read (reader name and
// path only — never a DID or record contents). For measuring and checks.
const LOG_PATHS = process.env.TVLOG_READER_LOG === "1";
function served<T>(reader: string, path: "index" | "pds", value: T): T {
  if (LOG_PATHS) console.info(`[readers] ${reader} ${path}`);
  return value;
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
): Promise<HistoryPage> {
  const did = agent.did;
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
  const page = store.watchRecordsPage(did, {
    limit: HISTORY_PAGE_SIZE,
    cursor: fromIndex ? cursor!.slice(INDEX_CURSOR.length) : null,
  });
  return served("history", "index", {
    entries: await historyEntries(asWatchRecords(did, page.records), "as-given"),
    ...(page.cursor ? { cursor: INDEX_CURSOR + page.cursor } : {}),
    ordered: true,
  });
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
): Promise<HistoryShowsPage> {
  const did = agent.did;
  const store = readyStore(did, routing);
  if (!store) {
    const watches = await getAllWatches(agent, did, routing.diary);
    return served("shows", "pds", await getHistoryShowsPage(watches, cursor));
  }
  return served("shows", "index", await showsPageFromIndex(store, did, cursor));
}

export async function showsPageFromIndex(
  store: Store,
  did: string,
  cursor?: string,
): Promise<HistoryShowsPage> {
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
      // The first dated watch, or "" — showStats counts it but times nothing.
      watchedAt: e.firstMs === null ? "" : new Date(e.firstMs).toISOString(),
    });
  }
  const shows = await enrichShowGroups(
    page.map((r) => ({
      tmdbId: r.tmdbId,
      lastIso: r.lastAt,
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
  if (!store) {
    return served("recent", "pds", await getRecentSeasons(agent, did, routing.diary, limit));
  }
  return served("recent", "index", await enrichRecentSeasons(recentSeasonKeysFromIndex(store, did, limit)));
}

export function recentSeasonKeysFromIndex(store: Store, did: string, limit: number) {
  return pickRecentSeasons(episodeWatchesForCards(store, did), limit);
}

// isEpisodeWatch's rule (records.ts / recentWatches.ts) over the index's
// TV episode rows: a time, and a positive integer TMDB id.
function* episodeWatchesForCards(store: Store, did: string) {
  for (const w of store.episodeWatchesByTime(did)) {
    const id = Number(w.tmdbId);
    if (!w.watchedAt || !Number.isInteger(id) || id <= 0) continue;
    yield w;
  }
}

/**
 * The account's listItem for a show (list state + watched episodes), for the
 * show/season/episode pages. Index: the stored copies of that show's
 * listItems, picked and shaped by the same code as the scan
 * (pickShowItem/toShowListItem). PDS: getShowListItem (a full listItem scan,
 * ~7-8 pages). Readiness without a routing check: listItems live in the
 * public repo under either routing (and spaces accounts aren't served).
 */
export async function showListItem(agent: Caller, tmdbId: number): Promise<ShowListItem | null> {
  const did = agent.did;
  const store = readyStore(did);
  if (!store) return served("show-state", "pds", await getShowListItem(agent, did, tmdbId));
  return served("show-state", "index", showListItemFromIndex(store, did, tmdbId));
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
  if (!store) {
    return served("show-diary", "pds", await getShowWatches(agent, did, routing.diary, tmdbId));
  }
  return served("show-diary", "index", showDiaryWatchesFromIndex(store, did, tmdbId));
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
 * The home's Watching grid. Index: the stored currently-watching listItems
 * (in listRecords order) and the same recent-watch window the PDS path reads
 * (newest 100 diary records by rkey, ranked by watchedAt, top 50), through
 * the same transforms — so the ranking is unchanged. PDS: getWatching (the
 * 60 s listItem cache / a ~7-page scan, plus one diary page).
 */
export async function watching(agent: Caller, routing: RecordRouting): Promise<WatchingResult> {
  const did = agent.did;
  const store = readyStore(did, routing);
  if (!store) return served("watching", "pds", await getWatching(agent, did, routing.diary));
  const { items, recent } = watchingInputsFromIndex(store, did);
  return served("watching", "index", await watchingFrom(items, recent));
}

export function watchingInputsFromIndex(store: Store, did: string) {
  return {
    items: toCurrentlyWatching(store.listItemRecords(did, { listType: "currently_watching_tv_shows" })),
    recent: newestWatches(
      store
        .watchRecordsByRkey(did, listWatchesWindow(WATCHING_RECENT_LIMIT))
        .map((r) => ({ uri: watchUri(did, r.rkey), value: r.value })),
      WATCHING_RECENT_LIMIT,
    ),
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
  const store = routing.watchlist.mode === "public" ? readyStore(did, routing) : null;
  if (!store) return served("watchlist", "pds", await listWatchlist(agent, did, routing.watchlist));
  return served("watchlist", "index", watchlistFromIndex(store, did));
}

export function watchlistFromIndex(store: Store, did: string): WatchlistShow[] {
  return toWatchlistShows(store.listItemRecords(did, { listType: "tv_show_watchlist" }));
}

/** For /api/appview/status: the caller's readiness, as the readers see it. */
export function readinessFor(did: string, routing: RecordRouting) {
  return indexReadiness(did, routing);
}
