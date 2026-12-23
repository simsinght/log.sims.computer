/**
 * Index-vs-PDS A/B checks for the readers, for GET /api/appview/status?ab=1
 * (signed-in caller only). Each check computes a reader's answer through BOTH
 * paths for the caller and compares them. The output is counts, hashes and
 * — with ?detail=1 — the first few differing KEYS (rkeys, TMDB ids,
 * season/episode numbers), never titles, notes or other record contents.
 *
 * The PDS side is the readers' own fallback functions, so this costs what
 * those cost (the history check walks the whole diary: ~1 request per 100
 * records). Read-only on the PDS.
 */
import { createHash } from "node:crypto";
import type { Agent } from "@atproto/api";
import type { RecordRouting } from "@/lib/atproto/routing";
import { listWatchPage, toWatchRecord, WATCH_COLLECTION, type WatchRecord } from "@/lib/atproto/records";
import type { Store } from "./store";
import { SHELF_LIST_TYPES, WATCHLIST_LIST_TYPE } from "@/lib/lists";
import { getAllWatches } from "@/lib/watchIndex";
import { getHistoryShowsPage, type HistoryShow, type HistoryShowsPage } from "@/lib/historyShows";
import { getHistorySeasonsPage, type HistorySeason } from "@/lib/historySeasons";
import {
  recentSeasonKeysFromIndex,
  showDiaryWatchesFromIndex,
  showListItemFromIndex,
  seasonsPageFromIndex,
  showsPageFromIndex,
  watchingInputsFromIndex,
  watchlistFromIndex,
} from "./readers";
import { getWatching, watchingFrom } from "@/lib/watching";
import { byEpisodeThenWatched, type EpisodeWatch } from "@/lib/watchIndex";
import { isEpisodeWatch, pickRecentSeasons } from "@/lib/recentWatches";
import {
  LIST_COLLECTION,
  LIST_ITEM_COLLECTION,
  listAllRecords,
  matchesWork,
  listCurrentlyWatching,
  listWatches,
  listWatchlist,
  pickShowItem,
  toShowListItem,
  type ShowListItem,
} from "@/lib/atproto/records";

type Caller = Agent & { did: string };

export interface AbResult {
  agree: boolean;
  index: { count: number; hash: string };
  pds: { count: number; hash: string; requests?: number };
  note?: string;
  firstDiff?: { at: number; index: string | null; pds: string | null }[];
}

function hash(lines: string[]): string {
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}

export function compareLines(index: string[], pds: string[], detail: boolean, note?: string): AbResult {
  const agree = index.length === pds.length && index.every((l, i) => l === pds[i]);
  const out: AbResult = {
    agree,
    index: { count: index.length, hash: hash(index) },
    pds: { count: pds.length, hash: hash(pds) },
    ...(note ? { note } : {}),
  };
  if (!agree && detail) {
    const diffs: AbResult["firstDiff"] = [];
    const n = Math.max(index.length, pds.length);
    for (let i = 0; i < n && diffs.length < 5; i++) {
      if (index[i] !== pds[i]) diffs.push({ at: i, index: index[i] ?? null, pds: pds[i] ?? null });
    }
    out.firstDiff = diffs;
  }
  return out;
}

// A watch as the history rows see it (keys only; no note text).
function watchKey(w: WatchRecord): string {
  const rkey = w.uri.split("/").pop();
  return [rkey, w.tmdbId, w.season ?? "", w.episode ?? "", w.watchedAt, w.rewatch ? 1 : 0].join(" ");
}

// The true watched order both paths must agree on: newest instant first,
// ties by rkey descending (the index's keyset order).
function trueOrder(a: WatchRecord, b: WatchRecord): number {
  const ta = Date.parse(a.watchedAt);
  const tb = Date.parse(b.watchedAt);
  const ma = Number.isNaN(ta) || ta === 0 ? null : ta;
  const mb = Number.isNaN(tb) || tb === 0 ? null : tb;
  if (ma !== mb) {
    if (ma === null) return 1;
    if (mb === null) return -1;
    return mb - ma;
  }
  const ra = a.uri.split("/").pop() ?? "";
  const rb = b.uri.split("/").pop() ?? "";
  return ra < rb ? 1 : ra > rb ? -1 : 0;
}

/**
 * /history Episodes: the index's full keyset walk (page by page, as the
 * client would load it) against the PDS's whole diary sorted into true
 * watched order. Also reports whether the PDS's own rkey-order pages would
 * have needed client re-sorting (the old "rows reorder after Load more").
 */
export async function abHistory(
  agent: Caller,
  routing: RecordRouting,
  store: Store,
  detail: boolean,
): Promise<AbResult & { pdsPagesOutOfOrder: number }> {
  const did = agent.did;
  const index: WatchRecord[] = [];
  let cursor: string | null = null;
  do {
    const page = store.watchRecordsPage(did, { limit: 50, cursor });
    for (const r of page.records) {
      const w = toWatchRecord({ uri: `at://${did}/${WATCH_COLLECTION}/${r.rkey}`, value: r.value });
      if (w) index.push(w);
    }
    cursor = page.cursor;
  } while (cursor);

  const pds: WatchRecord[] = [];
  let pdsCursor: string | undefined;
  let requests = 0;
  let outOfOrder = 0;
  let prevMin: number | null = null;
  for (let i = 0; i < 1000; i++) {
    const page = await listWatchPage(agent, did, routing.diary, { limit: 100, cursor: pdsCursor });
    requests++;
    pds.push(...page.watches);
    // Would a row on this page sort above a row already shown?
    const times = page.watches.map((w) => Date.parse(w.watchedAt)).filter((t) => !Number.isNaN(t));
    if (prevMin !== null && times.some((t) => t > (prevMin as number))) outOfOrder++;
    if (times.length) prevMin = Math.min(prevMin ?? Infinity, ...times);
    pdsCursor = page.cursor;
    if (!pdsCursor) break;
  }
  pds.sort(trueOrder);
  const res = compareLines(index.map(watchKey), pds.map(watchKey), detail);
  res.pds.requests = requests;
  return { ...res, pdsPagesOutOfOrder: outOfOrder };
}

async function walkShows(page: (cursor?: string) => Promise<HistoryShowsPage>): Promise<HistoryShow[]> {
  const out: HistoryShow[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 1000; i++) {
    const p = await page(cursor);
    out.push(...p.shows);
    cursor = p.cursor;
    if (!cursor) break;
  }
  return out;
}

function showKey(s: HistoryShow): string {
  const t = Date.parse(s.lastWatchedAt);
  return [s.tmdbId, Number.isNaN(t) ? "-" : t, JSON.stringify(s.stats)].join(" ");
}

/**
 * /history Shows: every page through the index against every page through
 * the in-memory watch index (the PDS path; builds it if cold). Compares
 * order, last-watched instant and the full stats object per show.
 */
export async function abShows(agent: Caller, routing: RecordRouting, store: Store, detail: boolean) {
  const pdsWatches = await getAllWatches(agent, agent.did, routing.diary);
  const pds = await walkShows((c) => getHistoryShowsPage(pdsWatches, c));
  const index = await walkShows((c) => showsPageFromIndex(store, agent.did, c));
  return compareLines(index.map(showKey), pds.map(showKey), detail);
}

/** /history Seasons: the same both-ways walk as Shows, per (show, season). */
export async function abSeasons(agent: Caller, routing: RecordRouting, store: Store, detail: boolean) {
  const walk = async (page: (c?: string) => Promise<{ seasons: HistorySeason[]; cursor?: string }>) => {
    const out: HistorySeason[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 1000; i++) {
      const p = await page(cursor);
      out.push(...p.seasons);
      cursor = p.cursor;
      if (!cursor) break;
    }
    return out;
  };
  const key = (s: HistorySeason) => {
    const t = Date.parse(s.lastWatchedAt);
    return [s.tmdbId, s.season, Number.isNaN(t) ? "-" : t, JSON.stringify(s.stats)].join(" ");
  };
  const pdsWatches = await getAllWatches(agent, agent.did, routing.diary);
  const pds = await walk((c) => getHistorySeasonsPage(pdsWatches, c));
  const index = await walk((c) => seasonsPageFromIndex(store, agent.did, c));
  return compareLines(index.map(key), pds.map(key), detail);
}

async function wholeDiary(agent: Caller, routing: RecordRouting): Promise<WatchRecord[]> {
  const out: WatchRecord[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 1000; i++) {
    const page = await listWatchPage(agent, agent.did, routing.diary, { limit: 100, cursor });
    out.push(...page.watches);
    cursor = page.cursor;
    if (!cursor) break;
  }
  return out;
}

/**
 * Profile "Recently watched": the index's 12 seasons against the same pick
 * over the WHOLE PDS diary in true watched order (what the row now means),
 * plus, for information, against the old newest-100-records window.
 */
export async function abRecent(agent: Caller, routing: RecordRouting, store: Store, detail: boolean) {
  const key = (k: { tmdbId: number; season: number; watchedAt: string }) =>
    `${k.tmdbId} ${k.season} ${Date.parse(k.watchedAt)}`;
  const index = recentSeasonKeysFromIndex(store, agent.did, 12).map(key);
  const all = (await wholeDiary(agent, routing)).filter(isEpisodeWatch).sort(trueOrder);
  const truth = pickRecentSeasons(all, 12).map(key);
  const window = pickRecentSeasons(
    (await listWatches(agent, agent.did, 100, routing.diary)).filter(isEpisodeWatch),
    12,
  ).map(key);
  return {
    ...compareLines(index, truth, detail, "pds = whole diary in true watched order"),
    oldWindowAgrees: compareLines(index, window, detail).agree,
  };
}

function itemKey(id: number, it: ShowListItem | null): string {
  if (!it) return `${id} none`;
  const rkey = it.uri.split("/").pop();
  const eps = it.watchedEpisodes.map((e) => `${e.seasonNumber}x${e.episodeNumber}`).join(",");
  return `${id} ${rkey} ${it.state} ${eps}`;
}

function noteHash(note: string | undefined): string {
  return note ? createHash("sha256").update(note).digest("hex").slice(0, 8) : "-";
}

function diaryKey(id: number, ws: EpisodeWatch[]): string {
  return `${id} ` + ws.map((w) => `${w.rkey}:${w.season}x${w.episode}@${w.watchedAt}#${noteHash(w.note)}`).join(",");
}

/**
 * Show/season/episode pages, for EVERY show the account has a listItem or a
 * watch for: (1) the show's listItem state + watched episodes, index vs the
 * scan's pick over one full PDS listItem read (getShowListItem's exact
 * logic, without re-scanning per show); (2) the show's episode watches
 * (notes, first-watch input), index vs the in-memory watch index.
 */
export async function abShowState(agent: Caller, routing: RecordRouting, store: Store, detail: boolean) {
  const did = agent.did;
  const scanned = await listAllRecords(agent, did, LIST_ITEM_COLLECTION);
  const pdsWatches = await getAllWatches(agent, did, routing.diary);
  const ids = new Set<number>();
  for (const r of scanned) {
    const i = r.value.identifiers as Record<string, unknown> | undefined;
    const n = Number(i?.tmdbId ?? i?.tmdbTvSeriesId);
    if (Number.isInteger(n) && n > 0) ids.add(n);
  }
  for (const w of pdsWatches) ids.add(Number(w.tmdbId));
  const sorted = [...ids].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  const idxItems: string[] = [];
  const pdsItems: string[] = [];
  const idxDiary: string[] = [];
  const pdsDiary: string[] = [];
  for (const id of sorted) {
    idxItems.push(itemKey(id, showListItemFromIndex(store, did, id)));
    const picked = pickShowItem(scanned, id);
    pdsItems.push(itemKey(id, picked ? toShowListItem(picked) : null));
    idxDiary.push(diaryKey(id, showDiaryWatchesFromIndex(store, did, id)));
    pdsDiary.push(
      diaryKey(id, pdsWatches.filter((w) => w.tmdbId === String(id)).sort(byEpisodeThenWatched)),
    );
  }
  return {
    shows: sorted.length,
    listItem: compareLines(idxItems, pdsItems, detail),
    diary: compareLines(idxDiary, pdsDiary, detail, "pds = in-memory watch index"),
  };
}

/**
 * Home Watching: the currently-watching items (in order) and the finished grid, index vs PDS; plus the public
 * watchlist (/watchlist, profile row). Titles/posters are not compared by
 * value — ids, order, episode lists and counts are.
 */
export async function abLists(agent: Caller, routing: RecordRouting, store: Store, detail: boolean) {
  const did = agent.did;
  const idx = watchingInputsFromIndex(store, did);
  const pItems = await listCurrentlyWatching(agent, did);
  const itemKey = (i: { tmdbId: number; addedAt: string; watchedEpisodes: { seasonNumber: number; episodeNumber: number }[] }) =>
    `${i.tmdbId} ${i.addedAt} ${i.watchedEpisodes.map((e) => `${e.seasonNumber}x${e.episodeNumber}`).join(",")}`;
  // The index ranks by each show's last dated watch over the whole history;
  // the PDS path only sees WATCHING_PDS_PAGES diary pages, so the grids can
  // legitimately differ when an older-written watch is the latest one.
  const [gi, gp] = [await watchingFrom(idx.items, idx.lastWatched, Date.now(), idx.recentAdds, idx.olderLastWatched), await getWatching(agent, did, routing.diary)];
  const gridKey = (r: Awaited<ReturnType<typeof getWatching>>) => [
    `count ${r.inProgressCount} recent ${r.recentCount}`,
    ...r.shows.map((s) => `${s.tmdbId} next ${s.next.seasonNumber}x${s.next.episodeNumber}`),
  ];
  const out: Record<string, unknown> = {
    watchingItems: compareLines(idx.items.map(itemKey), pItems.map(itemKey), detail),
    watchingGrid: compareLines(gridKey(gi), gridKey(gp), detail),
  };
  if (routing.watchlist.mode === "public") {
    const wl = (w: { tmdbId: number; addedAt: string; year: string | null }) => `${w.tmdbId} ${w.addedAt} ${w.year}`;
    out.watchlist = compareLines(
      watchlistFromIndex(store, did).map(wl),
      (await listWatchlist(agent, did, routing.watchlist)).map(wl),
      detail,
    );
  } else {
    out.watchlist = { skipped: "shared watchlist (space) is always read from the PDS" };
  }
  return out;
}

/**
 * What the write routes look up before writing: ensureList's list container
 * per list type, and removeFromWatchlist's item (a TV show on the watchlist),
 * index pick vs scan pick. (The per-show pick for log/catch-up is the
 * showState check's listItem comparison.)
 */
export async function abWriteLocate(agent: Caller, _routing: RecordRouting, store: Store, detail: boolean) {
  const did = agent.did;
  const types = SHELF_LIST_TYPES;
  const scannedLists = await listAllRecords(agent, did, LIST_COLLECTION);
  const idxLists = store.listRecordsRaw(did);
  const lists = compareLines(
    types.map((t) => `${t} ${idxLists.find((r) => r.value.listType === t)?.rkey ?? "-"}`),
    types.map((t) => `${t} ${scannedLists.find((r) => r.value.listType === t)?.uri.split("/").pop() ?? "-"}`),
    detail,
  );
  const scannedItems = await listAllRecords(agent, did, LIST_ITEM_COLLECTION);
  const onWatchlist = (v: Record<string, unknown>, id: string) =>
    matchesWork(v, id) && v.listType === WATCHLIST_LIST_TYPE;
  const ids = [...new Set(store.listItemRecords(did, {}).map((r) => {
    const i = r.value.identifiers as Record<string, unknown> | undefined;
    return String(i?.tmdbId ?? i?.tmdbTvSeriesId ?? "");
  }))].filter(Boolean).sort();
  const removal = compareLines(
    ids.map((id) => `${id} ${store.listItemRecords(did, { tmdbId: id }).find((r) => onWatchlist(r.value, id))?.rkey ?? "-"}`),
    ids.map((id) => `${id} ${scannedItems.find((r) => onWatchlist(r.value, id))?.uri.split("/").pop() ?? "-"}`),
    detail,
  );
  return { ensureList: lists, watchlistRemoval: removal };
}

type Check = (agent: Caller, routing: RecordRouting, store: Store, detail: boolean) => Promise<unknown>;

const CHECKS: Record<string, Check> = {
  history: abHistory,
  shows: abShows,
  seasons: abSeasons,
  recent: abRecent,
  showState: abShowState,
  lists: abLists,
  writeLocate: abWriteLocate,
};

/** Runs the named checks (all when `names` is null); a failing check reports its error name. */
export async function runAb(
  agent: Caller,
  routing: RecordRouting,
  store: Store,
  names: string[] | null,
  detail: boolean,
): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [name, check] of Object.entries(CHECKS)) {
    if (names && !names.includes(name)) continue;
    const started = Date.now();
    try {
      out[name] = { ...(await check(agent, routing, store, detail) as object), ms: Date.now() - started };
    } catch (err) {
      out[name] = { error: err instanceof Error ? err.name : "unknown" };
    }
  }
  return out;
}
