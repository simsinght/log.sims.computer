/**
 * What someone else has made public on tvlog, for /profile/<handle>: their
 * recently watched seasons (public at.stim.tv.log records), their custom
 * lists, and their favorites. Never a private note, never anything from a
 * space: an account whose diary lives in a private space shows no history
 * (and the page says nothing about why).
 *
 * Where it comes from:
 *  - the appview index, when it holds the account (it has signed in here),
 *    the account's diary is in its public repo and the index is ready for it
 *    (indexReadiness: backfilled, not stale, the stream up). Only rows that
 *    came from the public repo are read (a public-routed account's diary is
 *    its repo; private notes live in another table nothing here touches);
 *  - otherwise their PDS, through ./remote.ts (safeFetch), bounded: the
 *    newest 100 logs (one page), 50 list records, 300 list items, 100
 *    favorites, the settings record. A guest pays one profile read
 *    (tiers: GUEST_PROFILE_READS_PER_MIN) for a view that needs these.
 *
 * Views are cached per subject for a minute (bounded), so reloads and the
 * back button cost nothing. TMDB lookups for the recent cards are ordinary
 * (not `shared`) lookups, so a guest viewer spends their own TMDB allowance
 * on someone else's shows, never the shared one.
 */
import { withEpisodeFavorites } from "@/lib/historyRatings";
import { getStore, indexReadiness } from "@/lib/appview/service";
import {
  customListFromIndex,
  customListsFromIndex,
  publicHistoryPage,
  publicHistoryStore,
  recentSeasonKeysFromIndex,
} from "@/lib/appview/readers";
import { toWatchRecord, WATCH_COLLECTION } from "@/lib/atproto/records";
import { SETTINGS_COLLECTION, SETTINGS_RKEY, defaultMode, modeFromRecord } from "@/lib/atproto/diaryMode";
import { isSpacesPdsUrl } from "@/lib/atproto/spaces-hosts";
import {
  FAVORITE_COLLECTION,
  FAVORITE_COLLECTIONS,
  FAVORITE_KINDS,
  byOrder,
  dedupeFavorites,
  toFavorite,
  type Favorite,
  type FavoriteKind,
} from "@/lib/favorites";
import { sectionsOf, type FavoriteSection } from "@/lib/appview/readers";
import {
  LIST_COLLECTION,
  LIST_ITEM_COLLECTION,
  toCustomListDetail,
  toCustomLists,
  type CustomList,
  type CustomListDetail,
} from "@/lib/lists";
import {
  enrichRecentSeasons,
  isEpisodeWatch,
  pickRecentSeasons,
  RECENT_ROW_LIMIT,
  type RecentSeason,
  type RecentSeasonKey,
} from "@/lib/recentWatches";
import { takeGuestProfileRead } from "@/lib/tiers/server";
import { didDocInfo, getPublicRecord, listPublicRecords, type RemoteRecord } from "./remote";
import { cleanDisplayName } from "@/lib/displayName";
import { singleton } from "@/lib/singleton";
import { ttlCache } from "@/lib/ttlCache";
import { HISTORY_PAGE_SIZE, historyEntries, type HistoryPage } from "@/lib/history";
import { isFilterActive, type HistoryFilter } from "@/lib/historyFilter";
import { popfeedReadOn } from "@/lib/sources/read";
import { hiddenDids } from "@/lib/sources/popfeedIngest";

/** Read caps per view (PDS path). */
export const PERSON_LIMITS = {
  logs: 100,
  lists: 50,
  listItems: 300,
  // Per favorites collection (shows; seasons; episodes). An account not in
  // the index is read up to 20 pages (2,000 records) or ~3 s per
  // collection, whichever comes first, and sorted; past that bound the
  // order may be incomplete (docs/access-patterns.md). The profile row reads
  // only at.stim.tv.favorite (shows: a small collection). Indexed accounts
  // read the index, with no bound.
  favorites: 2000,
};

const FAVORITES_READ_MS = 3_000;

/** Favorite shows a profile's row needs (FAVORITES_ROW_LIMIT, plus one to know there are more). */
const ROW_SHOWS = 13;

const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 200;

export interface PersonData {
  recent: RecentSeasonKey[];
  lists: CustomList[];
  favorites: Favorite[];
}

export interface PersonView {
  recent: RecentSeason[];
  lists: CustomList[];
  favorites: Favorite[];
  /** Whether their History page has rows (tvlog logs, or dated Popfeed episode logs). */
  history: boolean;
}

export type PersonResult =
  | { ok: true; view: PersonView }
  | { ok: false; reason: "slow-down" | "unavailable" };

function errName(err: unknown): string {
  const e = err as { name?: string; status?: number };
  return [e?.name, e?.status].filter((x) => x !== undefined).join(":") || "unknown";
}

// --- the index ----------------------------------------------------------------------

/** The index's answer for `did`, or null when it can't give one (not held, not ready, a space diary). */
export function personDataFromIndex(did: string): PersonData | null {
  return fromIndex(did);
}

function fromIndex(did: string): PersonData | null {
  const store = getStore();
  if (!store) return null;
  try {
    const acct = store.getAccount(did);
    if (!acct || acct.routing !== "public" || !indexReadiness(did).ready) return null;
    // Lists and favorites only once the index has read them for this account.
    if (!store.hasOwnLists(did) || acct.favoritesIndexedAt == null) return null;
    return {
      recent: recentSeasonKeysFromIndex(store, did, RECENT_ROW_LIMIT),
      lists: customListsFromIndex(store, did).slice(0, PERSON_LIMITS.lists),
      // The row shows favorite SHOWS only: one small range of favorites_by_kind.
      favorites: store.favorites(did, { kind: "show", limit: ROW_SHOWS }),
    };
  } catch (err) {
    console.warn("[person] index read failed; reading the PDS", { error: errName(err) });
    return null;
  }
}

// --- their PDS --------------------------------------------------------------------------

/** Whether the account keeps its diary in its public repo (its settings record, else the host list). */
async function diaryIsPublic(did: string): Promise<boolean> {
  const { pds } = await didDocInfo(did);
  const hostListed = isSpacesPdsUrl(pds.toString());
  const rec = await getPublicRecord(did, SETTINGS_COLLECTION, SETTINGS_RKEY);
  // The record carries their tvlog display name too: a member's goes into
  // the directory (the next render of their page, the search, rows).
  try {
    const store = getStore();
    if (store?.isMember(did)) store.setFetchedTvName(did, cleanDisplayName(rec?.value.displayName), Date.now());
  } catch {
    // the directory's own refresh reads it later
  }
  const mode = rec ? modeFromRecord(rec.value, hostListed) : defaultMode(hostListed);
  return mode.diaryLocation === "repo";
}

function recentFromRecords(did: string, records: RemoteRecord[]): RecentSeasonKey[] {
  const watches = records
    .map((r) => toWatchRecord({ uri: `at://${did}/${WATCH_COLLECTION}/${r.rkey}`, value: r.value }))
    .filter((w): w is NonNullable<typeof w> => w !== null && isEpisodeWatch(w))
    // Newest watch first (ISO strings of one format compare as times).
    .sort((a, b) => (a.watchedAt < b.watchedAt ? 1 : a.watchedAt > b.watchedAt ? -1 : 0));
  return pickRecentSeasons(watches, RECENT_ROW_LIMIT);
}

async function fromPds(did: string): Promise<PersonData> {
  const [publicDiary, lists, items, favs] = await Promise.all([
    diaryIsPublic(did),
    listPublicRecords(did, LIST_COLLECTION, { limit: PERSON_LIMITS.lists, maxPages: 1 }),
    listPublicRecords(did, LIST_ITEM_COLLECTION, { limit: 100, maxPages: PERSON_LIMITS.listItems / 100 }),
    listPublicRecords(did, FAVORITE_COLLECTION, {
      limit: 100,
      maxPages: PERSON_LIMITS.favorites / 100,
      deadlineMs: Date.now() + FAVORITES_READ_MS,
    }),
  ]);
  // A diary in a private space: its public repo's logs (if any) aren't the diary.
  const logs = publicDiary
    ? await listPublicRecords(did, WATCH_COLLECTION, { limit: PERSON_LIMITS.logs, maxPages: 1 })
    : { records: [] };
  const uri = (c: string, r: RemoteRecord) => ({ uri: `at://${did}/${c}/${r.rkey}`, value: r.value });
  return {
    recent: recentFromRecords(did, logs.records),
    lists: toCustomLists(
      lists.records.map((r) => uri(LIST_COLLECTION, r)),
      items.records.map((r) => uri(LIST_ITEM_COLLECTION, r)),
    ).slice(0, PERSON_LIMITS.lists),
    favorites: favs.records
      .map((r) => toFavorite(r.rkey, r.value))
      // The row is shows only; a legacy season/episode record here is left
      // to the favorites page.
      .filter((f): f is Favorite => f !== null && f.season === null)
      .sort(byOrder),
  };
}

// --- the view -------------------------------------------------------------------------

const S = singleton("__tvlogPeople", () => ({
  cache: ttlCache<string, PersonData>({ ttlMs: CACHE_TTL_MS, max: CACHE_MAX }),
  inflight: new Map<string, Promise<PersonData>>(),
}));

/**
 * The public tvlog data of `did` (never the viewer's own: the page redirects
 * that to /profile). `slow-down` when a guest is out of profile reads,
 * `unavailable` when their PDS couldn't be read.
 */
async function personData(did: string): Promise<{ ok: true; data: PersonData } | { ok: false; reason: "slow-down" | "unavailable" }> {
  const hit = S.cache.get(did);
  if (hit) return { ok: true, data: hit };
  const indexed = fromIndex(did);
  if (indexed) return { ok: true, data: indexed };
  let p = S.inflight.get(did);
  if (!p) {
    if (!(await takeGuestProfileRead())) return { ok: false, reason: "slow-down" };
    p = fromPds(did).finally(() => S.inflight.delete(did));
    S.inflight.set(did, p);
  }
  try {
    return { ok: true, data: S.cache.set(did, await p) };
  } catch (err) {
    console.warn("[person] PDS read failed", { error: errName(err) });
    return { ok: false, reason: "unavailable" };
  }
}

const FAV = singleton("__tvlogPeopleFavorites", () => ({
  cache: ttlCache<string, Favorite[]>({ ttlMs: CACHE_TTL_MS, max: CACHE_MAX }),
}));

/**
 * Someone's favorites by kind for their favorites page, each section in
 * their order, the first `limits[kind]` of each. Indexed accounts: the
 * index (per-kind ranges, uncapped). Others: personData's bounded read.
 */
export async function personFavoriteSections(
  did: string,
  limits: Partial<Record<FavoriteKind, number>>,
): Promise<{ ok: true; sections: Record<FavoriteKind, FavoriteSection> } | { ok: false; reason: "slow-down" | "unavailable" }> {
  const store = getStore();
  try {
    const acct = store?.getAccount(did);
    if (store && acct && acct.favoritesIndexedAt != null && indexReadiness(did).ready) {
      const counts = store.favoriteCounts(did);
      const sections = {} as Record<FavoriteKind, FavoriteSection>;
      for (const kind of FAVORITE_KINDS) {
        const limit = limits[kind] ?? 0;
        sections[kind] = { kind, items: limit > 0 ? store.favorites(did, { kind, limit }) : [], total: counts[kind] };
      }
      return { ok: true, sections };
    }
  } catch (err) {
    console.warn("[person] index favorites read failed; reading the PDS", { error: errName(err) });
  }
  // Not in the index: each collection's bounded walk (cached a minute).
  let all = FAV.cache.get(did);
  if (!all) {
    if (!(await takeGuestProfileRead())) return { ok: false, reason: "slow-down" };
    try {
      const reads = await Promise.all(
        FAVORITE_COLLECTIONS.map((c) =>
          listPublicRecords(did, c, {
            limit: 100,
            maxPages: PERSON_LIMITS.favorites / 100,
            deadlineMs: Date.now() + FAVORITES_READ_MS,
          }).then((r) => r.records.map((x) => toFavorite(x.rkey, x.value, c)).filter((f): f is Favorite => f !== null)),
        ),
      );
      all = FAV.cache.set(did, dedupeFavorites(reads.flat()));
    } catch (err) {
      console.warn("[person] favorites read failed", { error: errName(err) });
      return { ok: false, reason: "unavailable" };
    }
  }
  return { ok: true, sections: sectionsOf(all, limits) };
}

/**
 * What the index holds of `did`'s Popfeed activity, for their profile (any
 * author, signed in here or not; no network): Recently watched cards from
 * their History's Popfeed rows (dated logs, and what they rated or wrote
 * about: an episode or season as that season's card, a show as a show
 * card), newest first, undated last; and whether their History has rows.
 */
export function popfeedRecent(did: string): { keys: RecentSeasonKey[]; history: boolean } {
  if (!popfeedReadOn() || hiddenDids().has(did)) return { keys: [], history: false };
  try {
    const store = getStore();
    if (!store || !store.hasPopfeedHistory(did)) return { keys: [], history: false };
    const keys: RecentSeasonKey[] = [];
    const seen = new Set<string>();
    for (const r of store.popfeedHistoryRecent(did, 300)) {
      const show = r.lvl === "w" || r.season === null;
      const k = `${r.tmdbId}:${show ? "show" : r.season}`;
      if (seen.has(k)) continue;
      seen.add(k);
      keys.push({
        tmdbId: r.tmdbId,
        season: show ? -1 : (r.season as number),
        watchedAt: r.watchedAt,
        ...(r.watchedAtPrecision ? { watchedAtPrecision: r.watchedAtPrecision } : {}),
        ...(show ? { show: true as const } : {}),
      });
      if (keys.length >= RECENT_ROW_LIMIT) break;
    }
    return { keys, history: keys.length > 0 };
  } catch {
    return { keys: [], history: false };
  }
}

/** tvlog's own recent seasons and the Popfeed ones, newest first, each card once. */
export function mergeRecent(own: RecentSeasonKey[], more: RecentSeasonKey[]): RecentSeasonKey[] {
  if (more.length === 0) return own;
  const key = (k: RecentSeasonKey) => `${k.tmdbId}:${k.show ? "show" : k.season}`;
  const out = new Map<string, RecentSeasonKey>();
  const order = (a: RecentSeasonKey, b: RecentSeasonKey) =>
    a.watchedAt === b.watchedAt ? 0 : a.watchedAt === "" ? 1 : b.watchedAt === "" ? -1 : a.watchedAt < b.watchedAt ? 1 : -1;
  for (const k of [...own, ...more].sort(order)) {
    if (!out.has(key(k))) out.set(key(k), k);
  }
  return [...out.values()].slice(0, RECENT_ROW_LIMIT);
}

/** personData, with the recent cards' titles and posters (TMDB, under the viewer's own allowance), and their Popfeed history from the index. */
export async function personView(did: string): Promise<PersonResult> {
  const r = await personData(did);
  const pf = popfeedRecent(did);
  // Their tvlog records couldn't be read (their PDS down, a guest out of
  // reads): what the index holds of them still shows, when it holds any.
  const data: PersonData = r.ok ? r.data : { recent: [], lists: [], favorites: [] };
  const recent = await enrichRecentSeasons(mergeRecent(data.recent, pf.keys));
  if (!r.ok && recent.length === 0) return r;
  return {
    ok: true,
    view: {
      recent,
      lists: data.lists,
      favorites: data.favorites,
      history: data.recent.length > 0 || pf.history,
    },
  };
}

// --- one public list ------------------------------------------------------------------

// Items read for one list on the PDS path: every page up to this (the list
// holds at most 500 shows, but its items share the collection with the
// shelves and the other lists).
const LIST_ITEM_PAGES = 20;

/**
 * One of `did`'s PUBLIC custom lists with its shows (the read-only list
 * page), or null when there is no such public list. The index when it holds
 * the account's lists, else their PDS (bounded; a guest pays one profile
 * read). Never a Friends or Private list: those live in spaces this never
 * reads (src/lib/friendsLists.ts reads a mutual's Friends lists).
 */
export async function personList(
  did: string,
  rkey: string,
): Promise<{ ok: true; list: CustomListDetail | null } | { ok: false; reason: "slow-down" | "unavailable" }> {
  try {
    const store = getStore();
    if (store && store.getAccount(did) && store.hasOwnLists(did) && indexReadiness(did).ready) {
      return { ok: true, list: customListFromIndex(store, did, rkey) };
    }
  } catch (err) {
    console.warn("[person] index list read failed; reading the PDS", { error: errName(err) });
  }
  if (!(await takeGuestProfileRead())) return { ok: false, reason: "slow-down" };
  try {
    const rec = await getPublicRecord(did, LIST_COLLECTION, rkey);
    if (!rec) return { ok: true, list: null };
    const uri = `at://${did}/${LIST_COLLECTION}/${rkey}`;
    const items = await listPublicRecords(did, LIST_ITEM_COLLECTION, { limit: 100, maxPages: LIST_ITEM_PAGES });
    return {
      ok: true,
      list: toCustomListDetail(
        { uri, value: rec.value },
        items.records
          .filter((r) => r.value.listUri === uri)
          .map((r) => ({ uri: `at://${did}/${LIST_ITEM_COLLECTION}/${r.rkey}`, value: r.value })),
      ),
    };
  } catch (err) {
    console.warn("[person] list read failed", { error: errName(err) });
    return { ok: false, reason: "unavailable" };
  }
}

// --- their full history ---------------------------------------------------------------


/** PDS pages read on past a page with no episode rows (movie logs only), to find a row. */
const PERSON_HISTORY_EMPTY_PAGES = 5;

const PUBLIC_DIARY = singleton("__tvlogPeopleDiaryPublic", () => ({
  cache: ttlCache<string, boolean>({ ttlMs: CACHE_TTL_MS, max: CACHE_MAX }),
}));

function watchRecordsOf(did: string, records: { rkey: string; value: Record<string, unknown> }[]) {
  return records.flatMap(
    (r) => toWatchRecord({ uri: `at://${did}/${WATCH_COLLECTION}/${r.rkey}`, value: r.value }) ?? [],
  );
}

/**
 * Whether someone's history page can be /history in full (Episodes /
 * Seasons / Shows, search, filters): only from the index (publicHistoryStore).
 * Otherwise it is the plain Episodes list, read live a page at a time.
 */
export function personHistoryIndexed(did: string): boolean {
  return publicHistoryStore(did) !== null;
}

/** Their History has no Episodes rows (only shows and seasons they rated, noted or logged): it opens on Shows. */
export function personHistoryEpisodesEmpty(did: string): boolean {
  try {
    const store = publicHistoryStore(did);
    return store !== null && !store.getAccount(did) && !store.popfeedHistoryHasEpisodes(did);
  } catch {
    return false;
  }
}

/**
 * One page of someone else's PUBLIC watch history (their full-history page),
 * newest first, HISTORY_PAGE_SIZE logs a page. The same sources and rule as
 * their profile's Recently watched row (personData): the index when it holds
 * the account with its diary in its public repo (true watched order), else
 * their public repo read live (one listRecords page, through ./remote.ts:
 * safeFetch, bounded, a guest paying one profile read a page). A diary kept
 * in a space is never read: no rows. `hasNote` is the log's own public note
 * only (friends-only and private notes live elsewhere and are never read).
 */
export async function personHistoryPage(
  did: string,
  cursor?: string,
  filter?: HistoryFilter,
): Promise<{ ok: true; page: HistoryPage } | { ok: false; reason: "slow-down" | "unavailable" }> {
  const filtered = filter !== undefined && isFilterActive(filter);
  const fromIndex = (cursor?.startsWith("ix:") ?? false) || (filtered && cursor !== undefined);
  try {
    // A new walk (no cursor) or one the index began; a search/filter only
    // ever runs on the index (the page offers none otherwise).
    const store = fromIndex || !cursor ? publicHistoryStore(did, fromIndex) : null;
    if (store) return { ok: true, page: withEpisodeFavorites(did, await publicHistoryPage(store, did, cursor, filtered ? filter : undefined)) };
    if (filtered) return { ok: true, page: { entries: [] } };
  } catch (err) {
    console.warn("[person] index history read failed; reading the PDS", { error: errName(err) });
  }
  // The PDS has no position for an index cursor: start its walk over (the
  // client de-duplicates rows it already has).
  if (filtered) return { ok: false, reason: "unavailable" };
  let next = fromIndex ? undefined : cursor;
  if (!(await takeGuestProfileRead())) return { ok: false, reason: "slow-down" };
  try {
    let publicDiary = PUBLIC_DIARY.cache.get(did);
    if (publicDiary === undefined) publicDiary = PUBLIC_DIARY.cache.set(did, await diaryIsPublic(did));
    if (!publicDiary) return { ok: true, page: { entries: [] } };
    for (let read = 1; ; read++) {
      const r = await listPublicRecords(did, WATCH_COLLECTION, { limit: HISTORY_PAGE_SIZE, maxPages: 1, cursor: next });
      next = r.complete ? undefined : r.cursor;
      const watches = watchRecordsOf(did, r.records);
      const entries = await historyEntries(watches);
      if (entries.length > 0 || !next || read >= PERSON_HISTORY_EMPTY_PAGES) {
        return { ok: true, page: { entries, ...(next ? { cursor: next } : {}) } };
      }
    }
  } catch (err) {
    console.warn("[person] history read failed", { error: errName(err) });
    return { ok: false, reason: "unavailable" };
  }
}
