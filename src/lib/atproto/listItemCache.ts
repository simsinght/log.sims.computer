// Short-lived cache of the listItem scan, for READ-ONLY surfaces.
//
// listRecords can't filter, so "which shows are on the watchlist" / "which are
// currently watching" is a scan of the whole listItem collection (~7
// sequential pages at ~650 items). The home (currently watching), /profile's
// Watchlist row and /watchlist (watchlist) each paid it, so tapping home ->
// profile -> See all cost three full scans in a row. This keeps the last scan
// per account for LIST_ITEMS_TTL_MS, shared by listCurrentlyWatching and
// listWatchlist only.
//
//  - Writes never read it: findWorkItem (log, catch-up, watchlist add/remove,
//    show state) always scans fresh, so a stale entry can't cause a duplicate
//    or a wrong putRecord.
//  - The app's own listItem writes drop it (invalidateListItems — called from
//    upsertListItemWithHistory, addToWatchlist, removeFromWatchlist and the
//    import job), and a generation counter keeps a scan that was already in
//    flight when the write landed from re-filling it with pre-write data.
//  - Staleness: a change made by ANOTHER client (another
//    tvlog process) shows up within LIST_ITEMS_TTL_MS.
//  - Slim: only the fields those two readers use are kept (no poster blob refs,
//    genres or credits), and only for the lists they read — plus, for Watched
//    Shows, just the show's identifiers (the home's Discover row leaves out
//    every shelved show, from this same scan).
//
// listItems only ever live in the public repo (the shared-watchlist space uses
// its own collection and is not cached), so the key is DID + "public".
// Single-process like the TMDB/OAuth caches; on globalThis so dev HMR doesn't
// fork it. Its one import (../singleton.ts) has none of its own, so it can be
// checked standalone.
import { singleton } from "../singleton.ts";
import { WATCHED_LIST_TYPE, WATCHING_LIST_TYPE, WATCHLIST_LIST_TYPE } from "../lists.ts";

const LIST_ITEMS_TTL_MS = 60 * 1000;
const LIST_ITEMS_MAX_ACCOUNTS = 50;

// cid only when "": an item read from another source (src/lib/sources), never written.
export type SlimItem = { value: Record<string, unknown>; cid?: "" };

interface ListItemsState {
  gen: number;
  value?: { at: number; items: SlimItem[] };
  inflight?: { gen: number; promise: Promise<SlimItem[]> };
}

const listItemsCache = singleton("__tvlogListItems", () => new Map<string, ListItemsState>());

function listItemsKey(did: string): string {
  return `${did}|public`;
}

const CACHED_LIST_TYPES = new Set([WATCHLIST_LIST_TYPE, WATCHING_LIST_TYPE]);

function slimListItem(value: Record<string, unknown>, cid?: string): SlimItem | null {
  const slim = slimValue(value);
  return slim && cid === "" ? { ...slim, cid: "" } : slim;
}

function slimValue(value: Record<string, unknown>): SlimItem | null {
  // Watched Shows: only which show it is, for the home's Discover row to
  // leave out (records.shelvedTvIds). The two readers above skip it.
  if (value.listType === WATCHED_LIST_TYPE) {
    return {
      value: {
        listType: value.listType,
        creativeWorkType: value.creativeWorkType,
        identifiers: value.identifiers,
      },
    };
  }
  if (!CACHED_LIST_TYPES.has(value.listType as string)) return null;
  const slim: Record<string, unknown> = {
    listType: value.listType,
    creativeWorkType: value.creativeWorkType,
    identifiers: value.identifiers,
    title: value.title,
    posterUrl: value.posterUrl,
    releaseDate: value.releaseDate,
    addedAt: value.addedAt,
    // Both lists: a watchlisted show can have watched episodes too (the
    // watchlist shows the count, the home grid takes it in progress).
    watchedEpisodes: value.watchedEpisodes,
  };
  return { value: slim };
}

export async function readListItemsCached(
  did: string,
  scan: () => Promise<{ value: Record<string, unknown>; cid?: string }[]>,
): Promise<SlimItem[]> {
  const key = listItemsKey(did);
  let st = listItemsCache.get(key);
  if (!st) {
    if (listItemsCache.size >= LIST_ITEMS_MAX_ACCOUNTS) {
      const oldest = listItemsCache.keys().next().value;
      if (oldest !== undefined) listItemsCache.delete(oldest);
    }
    st = { gen: 0 };
    listItemsCache.set(key, st);
  }
  if (st.value && Date.now() - st.value.at < LIST_ITEMS_TTL_MS) {
    return st.value.items;
  }
  if (st.inflight && st.inflight.gen === st.gen) return st.inflight.promise;

  const state = st;
  const gen = state.gen;
  const started = Date.now();
  const promise = scan()
    .then((records) => {
      const items = records
        .map((r) => slimListItem(r.value, r.cid))
        .filter((r): r is SlimItem => r !== null);
      // A write since this scan started may or may not be in it: don't keep it.
      if (state.gen === gen) state.value = { at: started, items };
      return items;
    })
    .finally(() => {
      if (state.inflight?.promise === promise) state.inflight = undefined;
    });
  state.inflight = { gen, promise };
  return promise;
}

/** Drops the account's cached listItem scan after the app wrote list items. */
export function invalidateListItems(did: string): void {
  const st = listItemsCache.get(listItemsKey(did));
  if (!st) return;
  st.gen++;
  st.value = undefined;
  st.inflight = undefined;
}

