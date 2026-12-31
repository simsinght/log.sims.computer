/**
 * Reading other apps' records for the signed-in account, where they live
 * (./popfeed.ts maps them), WITHOUT EVER DELAYING A PAGE. Readers only ever
 * see the account's stored snapshot of its Popfeed TV records (shelves with
 * their ticks, show/season ratings): from memory, else from its durable
 * copy (the backend the appview installs: its store). Nothing here reads
 * the network on a reader's behalf.
 *
 * The snapshot is refreshed in the background (stale-while-revalidate): on
 * a signed-in request (notePopfeedActivity, from the appview's routing hook)
 * whose account has no snapshot or one older than its TTL (an hour when the
 * account has Popfeed TV records, a day when it has none), a refresh is
 * started outside the request (src/lib/rootContext.ts inRoot, as the
 * appview's re-reads and the TMDB cache's refreshes are) and not awaited.
 * One refresh per account at a time, at most MAX_REFRESHES across accounts
 * (a request that finds no room leaves it to a later one), failures
 * swallowed and counted. No timers, no polling. So the account's very
 * first page shows its tvlog records only; Popfeed's appear from the next
 * page view once the refresh has landed (a few hundred ms to a few seconds:
 * public listRecords of three collections). A refresh that changed the
 * shelves drops the PDS path's listItem cache (else the next minute of PDS
 * reads would merge the shelves from before it), and while the FIRST one
 * runs for an account with Popfeed records (popfeedFirstSnapshotPending)
 * the home shows Next up loading and refreshes itself once.
 *
 * TVLOG_POPFEED=off (config.ts popfeedReadOff): Popfeed is ignored
 * entirely; an account's stored snapshot is dropped on its next request.
 *
 * Erasable TS, relative imports only (loaded under strip-types by the checks
 * through ../atproto/listCopy.ts).
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, listRecords } from "../atproto/write.ts";
import {
  LIST_ITEM_COLLECTION,
  POPFEED_LIST_COLLECTION,
  POPFEED_LIST_ITEM_COLLECTION,
  isShelfListType,
  listUriFor,
  shelfListRkey,
  type KeyedRecord,
} from "../lists.ts";
import { TV_SHOW_WORK_TYPE } from "../mediaType.ts";
import { RATING_COLLECTION, toRating } from "../ratings.ts";
import { singleton } from "../singleton.ts";
import { popfeedReadOff } from "../config.ts";
import { inRoot } from "../rootContext.ts";
import { count } from "../metrics/counters.ts";
import { invalidateListItems } from "../atproto/listItemCache.ts";
import {
  POPFEED_REVIEW_COLLECTION,
  popfeedRatings,
  popfeedShelfRecords,
  type SourceLists,
  type SourceRecord,
  type SourcedRating,
} from "./popfeed.ts";

// How old a snapshot may be before a request refreshes it (in the background).
export const SNAPSHOT_TTL_MS = 60 * 60 * 1000;
export const SNAPSHOT_TTL_ABSENT_MS = 24 * 60 * 60 * 1000;
// Refreshes running at once across all accounts.
export const MAX_REFRESHES = 2;
const MAX_MEMORY = 500;
const MAX_PAGES = 200;

export function popfeedReadOn(): boolean {
  return !popfeedReadOff();
}

// --- the stored snapshot ------------------------------------------------------

/**
 * One shelf show, compactly (rebuilt into a listItem value on read): what
 * the shelf readers use. Display fields beyond these come from TMDB as for
 * any item; episode TMDB ids are not kept (nothing reads them from a shelf).
 */
interface StoredShow {
  t: string; // the show's TMDB id
  l: string; // shelf listType
  ti?: string; // title
  p?: string; // posterUrl (TMDB's prefix dropped: "~" + the rest)
  r?: string; // releaseDate
  a?: string; // addedAt
  im?: string; // imdbId
  e?: string; // watched episodes: "1:1-10,12;2:1-8" (season:ranges)
}

const TMDB_IMG = "https://image.tmdb.org/t/p/";

/** Watched episodes as "season:ranges;..." (sorted, ranges collapsed). */
export function encodeEpisodes(eps: { seasonNumber: number; episodeNumber: number }[]): string {
  const bySeason = new Map<number, number[]>();
  for (const e of eps) {
    let a = bySeason.get(e.seasonNumber);
    if (!a) bySeason.set(e.seasonNumber, (a = []));
    a.push(e.episodeNumber);
  }
  const out: string[] = [];
  for (const season of [...bySeason.keys()].sort((x, y) => x - y)) {
    const ns = [...new Set(bySeason.get(season))].sort((x, y) => x - y);
    const parts: string[] = [];
    for (let i = 0; i < ns.length; ) {
      let j = i;
      while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
      parts.push(i === j ? `${ns[i]}` : `${ns[i]}-${ns[j]}`);
      i = j + 1;
    }
    out.push(`${season}:${parts.join(",")}`);
  }
  return out.join(";");
}

export function decodeEpisodes(s: string): { seasonNumber: number; episodeNumber: number }[] {
  const out: { seasonNumber: number; episodeNumber: number }[] = [];
  for (const part of s.split(";")) {
    const [season, ranges] = part.split(":");
    if (ranges === undefined) continue;
    for (const r of ranges.split(",")) {
      const [a, b] = r.split("-").map(Number);
      for (let n = a; n <= (b ?? a); n++) out.push({ seasonNumber: Number(season), episodeNumber: n });
    }
  }
  return out;
}

/** One show or season rating, compactly. */
interface StoredRating {
  k: string; // the tvlog rating key
  r: number;
  v?: string; // review text
  ti?: string;
  c: string; // createdAt
}

/** What is stored per account (the backend's value). */
export interface PopfeedSnapshot {
  v: 1;
  shows: StoredShow[];
  ratings: StoredRating[];
  checkedAt: number;
}

export interface PopfeedSnapshotBackend {
  get(did: string): PopfeedSnapshot | null;
  set(did: string, snap: PopfeedSnapshot): void;
  delete(did: string): void;
}

interface Live {
  snap: PopfeedSnapshot;
  lists?: SourceLists;
  ratings?: Map<string, SourcedRating>;
}

const ST = singleton("__tvlogPopfeedSnapshots", () => ({
  mem: new Map<string, Live>(),
  backend: null as PopfeedSnapshotBackend | null,
  inflight: new Set<string>(),
  running: 0,
  // With Popfeed off: accounts whose stored snapshot was dropped (this process).
  dropped: new Set<string>(),
  // Accounts whose running refresh has already read a Popfeed record (cleared when it ends).
  seen: new Set<string>(),
  // Accounts whose last refresh failed (a success clears it; bounded).
  failed: new Set<string>(),
}));

/** Installs the durable home of the snapshots (the appview store). */
export function setPopfeedSnapshotBackend(b: PopfeedSnapshotBackend | null): void {
  ST.backend = b;
}

function remember(did: string, l: Live): void {
  if (!ST.mem.has(did) && ST.mem.size >= MAX_MEMORY) {
    const oldest = ST.mem.keys().next().value;
    if (oldest !== undefined) ST.mem.delete(oldest);
  }
  ST.mem.set(did, l);
}

function live(did: string): Live | null {
  if (!popfeedReadOn()) return null;
  const m = ST.mem.get(did);
  if (m) return m;
  try {
    const snap = ST.backend?.get(did) ?? null;
    if (!snap || snap.v !== 1) return null;
    const l: Live = { snap };
    remember(did, l);
    return l;
  } catch {
    return null;
  }
}

/** The account's stored snapshot (null: none yet, or Popfeed is off). */
export function popfeedSnapshot(did: string): PopfeedSnapshot | null {
  return live(did)?.snap ?? null;
}

export function snapshotIsStale(s: PopfeedSnapshot | null, now: number = Date.now()): boolean {
  if (!s) return true;
  const any = s.shows.length > 0 || s.ratings.length > 0;
  return now - s.checkedAt > (any ? SNAPSHOT_TTL_MS : SNAPSHOT_TTL_ABSENT_MS);
}

// --- what readers see (no network) -----------------------------------------------

function showValue(did: string, s: StoredShow): Record<string, unknown> {
  const identifiers: Record<string, string> = { tmdbId: s.t };
  if (s.im) identifiers.imdbId = s.im;
  const v: Record<string, unknown> = {
    $type: LIST_ITEM_COLLECTION,
    identifiers,
    creativeWorkType: TV_SHOW_WORK_TYPE,
    listUri: listUriFor(did, shelfListRkey(s.l)),
    listType: s.l,
  };
  if (s.ti) v.title = s.ti;
  if (s.p) v.posterUrl = s.p.startsWith("~") ? TMDB_IMG + s.p.slice(1) : s.p;
  if (s.r) v.releaseDate = s.r;
  if (s.e) v.watchedEpisodes = decodeEpisodes(s.e);
  v.addedAt = s.a ?? "1970-01-01T00:00:00.000Z";
  return v;
}

const EMPTY: SourceLists = { lists: [], items: [] };

/**
 * The account's Popfeed TV shelf items as tvlog records (cid ""; key the
 * show's TMDB id), from its stored snapshot. No network.
 */
export function popfeedListsNow(did: string): SourceLists {
  const l = live(did);
  if (!l) return EMPTY;
  if (!l.lists) {
    l.lists = {
      lists: [],
      items: l.snap.shows.map((s) => ({ uri: `at://${did}/${LIST_ITEM_COLLECTION}/${s.t}`, cid: "", value: showValue(did, s) })),
    };
  }
  return l.lists;
}

/** The account's Popfeed shelf item for a show (cid ""), or null. No network. */
export function popfeedShelfItemNow(did: string, tmdbId: number): SourceRecord | null {
  return popfeedListsNow(did).items.find((it) => it.uri.endsWith(`/${tmdbId}`)) ?? null;
}

/** The account's Popfeed show and season ratings by tvlog rating key. No network. */
export function popfeedRatingsNow(did: string): Map<string, SourcedRating> {
  const l = live(did);
  if (!l) return new Map();
  if (!l.ratings) {
    const m = new Map<string, SourcedRating>();
    for (const r of l.snap.ratings) {
      const tmdbId = r.k.split("-")[0];
      const season = /-s(\d+)$/.exec(r.k)?.[1];
      const rating = toRating(r.k, {
        $type: RATING_COLLECTION,
        tmdbId,
        ...(season !== undefined ? { season: Number(season) } : {}),
        rating: r.r,
        ...(r.v ? { review: r.v } : {}),
        ...(r.ti ? { title: r.ti } : {}),
        createdAt: r.c,
      });
      if (rating) m.set(r.k, { ...rating, source: "popfeed" });
    }
    l.ratings = m;
  }
  return l.ratings;
}

// --- the background refresh ---------------------------------------------------------

const PAGE_LIMIT = 100;

/**
 * Every record of a collection, a page at a time. A page shorter than the
 * limit is the last (the PDS still sends a cursor with it, so following it
 * would cost one more, empty, request per collection); a full page goes on.
 */
async function keyed(agent: Agent, did: string, collection: string): Promise<KeyedRecord[]> {
  const out: KeyedRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, PUBLIC_REPO, { repo: did, collection, limit: PAGE_LIMIT, cursor });
    count("sources.popfeedPages");
    if (res.records.length > 0) ST.seen.add(did);
    for (const r of res.records) out.push({ rkey: r.uri.split("/").pop() ?? "", value: r.value });
    cursor = res.cursor;
    if (!cursor || res.records.length < PAGE_LIMIT) break;
  }
  return out;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

/** Pure: the snapshot of an account's Popfeed records (see ./popfeed.ts for the mapping). */
export function buildSnapshot(did: string, lists: KeyedRecord[], items: KeyedRecord[], reviews: KeyedRecord[], now: number): PopfeedSnapshot {
  const shelves = popfeedShelfRecords(did, lists, items, new Date(now).toISOString());
  const shows: StoredShow[] = [];
  for (const it of shelves.items) {
    const v = it.value;
    if (!isShelfListType(v.listType)) continue;
    const ids = (v.identifiers ?? {}) as Record<string, unknown>;
    const s: StoredShow = { t: String(ids.tmdbId), l: v.listType as string };
    if (str(v.title)) s.ti = v.title as string;
    const poster = str(v.posterUrl);
    if (poster) s.p = poster.startsWith(TMDB_IMG) ? "~" + poster.slice(TMDB_IMG.length) : poster;
    if (str(v.releaseDate)) s.r = v.releaseDate as string;
    if (str(v.addedAt)) s.a = v.addedAt as string;
    if (str(ids.imdbId)) s.im = ids.imdbId as string;
    if (Array.isArray(v.watchedEpisodes) && v.watchedEpisodes.length > 0) {
      s.e = encodeEpisodes(v.watchedEpisodes as { seasonNumber: number; episodeNumber: number }[]);
    }
    shows.push(s);
  }
  const ratings: StoredRating[] = [];
  for (const [k, r] of popfeedRatings(reviews)) {
    if (r.rating === null) continue;
    ratings.push({ k, r: r.rating, ...(r.review ? { v: r.review } : {}), ...(r.title ? { ti: r.title } : {}), c: r.createdAt });
  }
  return { v: 1, shows, ratings, checkedAt: now };
}

/** Reads the account's Popfeed records and stores the new snapshot (awaitable: the background refresh, and checks). */
export async function refreshPopfeedSnapshot(agent: Agent, did: string): Promise<PopfeedSnapshot> {
  const [lists, items, reviews] = await Promise.all([
    keyed(agent, did, POPFEED_LIST_COLLECTION),
    keyed(agent, did, POPFEED_LIST_ITEM_COLLECTION),
    keyed(agent, did, POPFEED_REVIEW_COLLECTION),
  ]);
  const snap = buildSnapshot(did, lists, items, reviews, Date.now());
  const prev = live(did)?.snap ?? null;
  remember(did, { snap });
  try {
    ST.backend?.set(did, snap);
  } catch {
    // the durable copy is an optimisation; this process has it
  }
  count("sources.popfeedRefreshes");
  // What the PDS path's 60 s listItem scan (../atproto/listItemCache.ts)
  // merged is now out of date: dropped, so the next read merges this one.
  if (!prev || JSON.stringify(prev.shows) !== JSON.stringify(snap.shows)) invalidateListItems(did);
  return snap;
}

/**
 * On a signed-in request: when the account's snapshot is missing or stale,
 * start a refresh outside the request and return at once (see the header).
 * With Popfeed off, drop any stored snapshot instead. Never throws.
 */
export function notePopfeedActivity(agent: Agent, did: string): void {
  try {
    if (!popfeedReadOn()) {
      if (ST.dropped.has(did)) return;
      ST.dropped.add(did);
      ST.mem.delete(did);
      ST.backend?.delete(did);
      return;
    }
    if (!snapshotIsStale(popfeedSnapshot(did))) return;
    if (ST.inflight.has(did) || ST.running >= MAX_REFRESHES) return;
    ST.inflight.add(did);
    ST.running++;
    void inRoot(async () => {
      try {
        await refreshPopfeedSnapshot(agent, did);
        ST.failed.delete(did);
      } catch {
        count("sources.popfeedFailures");
        if (ST.failed.size >= MAX_MEMORY) ST.failed.clear();
        ST.failed.add(did);
      } finally {
        ST.inflight.delete(did);
        ST.seen.delete(did);
        ST.running--;
      }
    });
  } catch {
    // never fail a request over this
  }
}

/**
 * Whether the account's FIRST snapshot is being built right now (a refresh
 * running, none stored yet, the last one didn't fail) and something cheap
 * says it has Popfeed records: the running refresh already read one, or
 * `hasPopfeedHere()` (the caller's index: Popfeed logs, reviews or notes of
 * the account's, ingested for everyone). The home then shows Next up as
 * loading and refreshes itself once (src/components/HomeFreshness.tsx). An
 * account with no Popfeed records is never pending once its refresh has
 * read nothing. No network.
 */
export function popfeedFirstSnapshotPending(did: string, hasPopfeedHere: () => boolean): boolean {
  try {
    if (!popfeedReadOn() || !ST.inflight.has(did) || ST.failed.has(did) || popfeedSnapshot(did) !== null) return false;
    return ST.seen.has(did) || hasPopfeedHere();
  } catch {
    return false;
  }
}

/** For checks: whether a refresh is running for the account. */
export function popfeedRefreshing(did: string): boolean {
  return ST.inflight.has(did);
}

/** For checks: forget every snapshot and refresh. */
export function resetSources(): void {
  ST.mem.clear();
  ST.inflight.clear();
  ST.dropped.clear();
  ST.seen.clear();
  ST.failed.clear();
  ST.running = 0;
  ST.backend = null;
}
