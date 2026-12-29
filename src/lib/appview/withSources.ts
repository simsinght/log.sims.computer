/**
 * The appview store as an account's own list readers see it, with the
 * account's other sources merged in (src/lib/sources). Used by
 * ./service.ts readyListStore. Pure over the store and the stored
 * snapshot: no network.
 */
import { SHELF_LIST_TYPES, WATCHLIST_LIST_TYPE } from "../lists.ts";
import { popfeedListsNow, popfeedReadOn } from "../sources/read.ts";
import type { Store } from "./store.ts";
import type { RawRecord } from "./storeRows.ts";

/**
 * The store as the account's own list readers see it: tvlog's indexed
 * records with the account's Popfeed shelf items (its stored snapshot, no
 * network) merged in by src/lib/sources/popfeed.ts's rule: a show tvlog has
 * a shelf item for is tvlog's alone, any other show on Popfeed's shelves is
 * added (cid "", key the show's TMDB id). Only listItemRecords, knownTvIds
 * and homeFlags change, and only for `did`; everything else is the store.
 */
export function withPopfeed(store: Store, did: string): Store {
  const pf = popfeedListsNow(did).items;
  if (pf.length === 0) return store;
  let extra: RawRecord[] | null = null;
  const added = (): RawRecord[] => {
    if (extra) return extra;
    const own = new Set<string>();
    for (const t of SHELF_LIST_TYPES) for (const r of store.listItemRecords(did, { listType: t })) own.add(r.rkey);
    extra = pf
      .map((it) => ({ rkey: it.uri.slice(it.uri.lastIndexOf("/") + 1), cid: "", value: it.value }))
      .filter((r) => !own.has(r.rkey));
    return extra;
  };
  const desc = (a: RawRecord, b: RawRecord) => (a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0);
  return new Proxy(store, {
    get(target, prop, receiver) {
      if (prop === "listItemRecords") {
        return (d: string, by: { listType?: string; tmdbId?: number | string }) => {
          const rows = target.listItemRecords(d, by);
          if (d !== did) return rows;
          const more = added().filter(
            (r) =>
              (by.listType === undefined || r.value.listType === by.listType) &&
              (by.tmdbId === undefined || (r.value.identifiers as Record<string, unknown>)?.tmdbId === String(by.tmdbId)),
          );
          return more.length === 0 ? rows : [...rows, ...more].sort(desc);
        };
      }
      if (prop === "knownTvIds") {
        return (d: string) => {
          const ids = target.knownTvIds(d);
          return d !== did ? ids : [...new Set([...ids, ...added().map((r) => r.rkey)])];
        };
      }
      if (prop === "homeFlags") {
        return (d: string) => {
          const f = target.homeFlags(d);
          return d !== did || f.hasWatchlist ? f : { ...f, hasWatchlist: added().some((r) => r.value.listType === WATCHLIST_LIST_TYPE) };
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}


/**
 * The store as History's readers see `did`'s diary: with the account's
 * dated Popfeed episode logs merged in (watchesStore HISTORY_WATCHES: day
 * precision, a log tvlog already has for that episode and day left out),
 * for the History views, their search and filters, and Recently watched.
 * Only those reads change, only for `did`, and only when Popfeed is on and
 * the account has such logs here; everything else (Next up, show pages,
 * ticks, the A/B check) keeps tvlog's own diary.
 */
export function withPopfeedHistory(store: Store, did: string): Store {
  if (!popfeedReadOn()) return store;
  let has: boolean | null = null;
  const on = (d: string): boolean => {
    if (d !== did) return false;
    if (has === null) {
      try {
        has = store.hasPopfeedEpisodeLogs(did);
      } catch {
        has = false;
      }
    }
    return has;
  };
  return new Proxy(store, {
    get(target, prop, receiver) {
      switch (prop) {
        case "watchRecordsPage":
          return (d: string, opts: Parameters<Store["watchRecordsPage"]>[1]) => target.watchRecordsPage(d, { ...opts, sources: on(d) });
        case "showsByLastEpisodeWatch":
          return (d: string, opts: Parameters<Store["showsByLastEpisodeWatch"]>[1]) =>
            target.showsByLastEpisodeWatch(d, { ...opts, sources: on(d) });
        case "seasonsByLastEpisodeWatch":
          return (d: string, opts: Parameters<Store["seasonsByLastEpisodeWatch"]>[1]) =>
            target.seasonsByLastEpisodeWatch(d, { ...opts, sources: on(d) });
        case "firstEpisodeWatches":
          return (d: string, ids: (number | string)[]) => target.firstEpisodeWatches(d, ids, on(d));
        case "episodeWatchesByTime":
          return (d: string) => target.episodeWatchesByTime(d, on(d));
        case "episodeWatchFacts":
          return (d: string) => target.episodeWatchFacts(d, on(d));
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}
