/**
 * Reading other apps' records for the signed-in account, where they live
 * (./popfeed.ts maps them): public listRecords of its own repo (no scope),
 * on demand only, cached per account for SOURCE_TTL_MS. No timers, no
 * polling, nothing written.
 *
 * Per account it also keeps a small state (PopfeedState): how many shelf
 * shows its Popfeed records add to its own, and whether it has Popfeed show
 * or season ratings. The appview index holds only tvlog's own records, so
 * list reads take the index only while Popfeed adds no show
 * (src/lib/appview/service.ts listReadiness), and ratings skip the Popfeed
 * read for an account with none. The state is refreshed on a request once
 * it is older than its TTL (STATE_TTL_MS, or STATE_TTL_ABSENT_MS for an
 * account with no Popfeed TV records at all), and kept durably through the
 * backend the appview installs (setPopfeedStateBackend: its store), so a
 * restart doesn't probe every account again.
 *
 * TVLOG_POPFEED=off (config.ts popfeedReadOff): Popfeed is ignored entirely.
 *
 * Erasable TS, relative imports only (loaded under strip-types by the checks
 * through ../atproto/listCopy.ts).
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, listRecords } from "../atproto/write.ts";
import { POPFEED_LIST_COLLECTION, POPFEED_LIST_ITEM_COLLECTION, type KeyedRecord } from "../lists.ts";
import { singleton } from "../singleton.ts";
import { popfeedReadOff } from "../config.ts";
import { count } from "../metrics/counters.ts";
import {
  POPFEED_REVIEW_COLLECTION,
  addedShows,
  popfeedRatings,
  popfeedShelfRecords,
  type SourceLists,
  type SourcedRating,
} from "./popfeed.ts";

// How long a read of the account's Popfeed records is reused: a change made
// in Popfeed shows in tvlog within this.
export const SOURCE_TTL_MS = 10 * 60 * 1000;
// How long the per-account state stands before a request refreshes it.
export const STATE_TTL_MS = 10 * 60 * 1000;
export const STATE_TTL_ABSENT_MS = 24 * 60 * 60 * 1000;
const MAX_ACCOUNTS = 500;
const MAX_PAGES = 500;

export function popfeedReadOn(): boolean {
  return !popfeedReadOff();
}

// --- cached reads ------------------------------------------------------------

interface Entry<T> {
  at: number;
  value?: T;
  inflight?: Promise<T>;
}

function cache<T>(name: string) {
  const m = singleton(name, () => new Map<string, Entry<T>>());
  return {
    get: async (did: string, load: () => Promise<T>, maxAgeMs: number = SOURCE_TTL_MS): Promise<T> => {
      const e = m.get(did);
      if (e?.value !== undefined && Date.now() - e.at < maxAgeMs) return e.value;
      if (e?.inflight) return e.inflight;
      if (!e && m.size >= MAX_ACCOUNTS) {
        const oldest = m.keys().next().value;
        if (oldest !== undefined) m.delete(oldest);
      }
      const entry: Entry<T> = e ?? { at: 0 };
      const started = Date.now();
      entry.inflight = load()
        .then((v) => {
          entry.value = v;
          entry.at = started;
          return v;
        })
        .finally(() => {
          entry.inflight = undefined;
        });
      m.set(did, entry);
      return entry.inflight;
    },
    clear: () => m.clear(),
  };
}

const listsCache = cache<SourceLists>("__tvlogPopfeedLists");
const ratingsCache = cache<Map<string, SourcedRating>>("__tvlogPopfeedRatings");

// Every record of a collection in the account's public repo (newest key
// first), up to MAX_PAGES pages.
async function keyed(agent: Agent, did: string, collection: string): Promise<KeyedRecord[]> {
  const out: KeyedRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, PUBLIC_REPO, { repo: did, collection, limit: 100, cursor });
    for (const r of res.records) out.push({ rkey: r.uri.split("/").pop() ?? "", value: r.value });
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) break;
  }
  return out;
}

const NO_LISTS: SourceLists = { lists: [], items: [] };

/** The account's Popfeed TV shelves as tvlog records (cid ""), cached. */
export async function popfeedLists(agent: Agent, did: string, maxAgeMs?: number): Promise<SourceLists> {
  if (!popfeedReadOn()) return NO_LISTS;
  return listsCache.get(
    did,
    async () => {
      count("sources.popfeedReads");
      const [lists, items] = await Promise.all([keyed(agent, did, POPFEED_LIST_COLLECTION), keyed(agent, did, POPFEED_LIST_ITEM_COLLECTION)]);
      return popfeedShelfRecords(did, lists, items, new Date().toISOString());
    },
    maxAgeMs,
  );
}

/** The account's Popfeed shelf item for a show (cid ""), or null. */
export async function popfeedShelfItem(agent: Agent, did: string, tmdbId: number) {
  const r = await popfeedLists(agent, did);
  return r.items.find((it) => it.uri.endsWith(`/${tmdbId}`)) ?? null;
}

/** The account's Popfeed show and season ratings by tvlog rating key, cached. */
export async function popfeedRatingsOf(agent: Agent, did: string, maxAgeMs?: number): Promise<Map<string, SourcedRating>> {
  if (!popfeedReadOn()) return new Map();
  return ratingsCache.get(
    did,
    async () => {
      count("sources.popfeedReads");
      return popfeedRatings(await keyed(agent, did, POPFEED_REVIEW_COLLECTION));
    },
    maxAgeMs,
  );
}

// --- the per-account state ---------------------------------------------------

export interface PopfeedState {
  // Shelf shows Popfeed has and tvlog has no item for (0: tvlog's own
  // records are the whole picture, and list reads may take the index).
  addedShows: number;
  // Whether there are Popfeed TV records at all (shelf items or ratings).
  any: boolean;
  // Whether there are Popfeed show or season ratings.
  ratings: boolean;
  checkedAt: number;
}

export interface PopfeedStateBackend {
  get(did: string): PopfeedState | null;
  set(did: string, state: PopfeedState): void;
}

const ST = singleton("__tvlogPopfeedState", () => ({
  mem: new Map<string, PopfeedState>(),
  backend: null as PopfeedStateBackend | null,
  inflight: new Map<string, Promise<PopfeedState>>(),
}));

/** Installs the durable home of the state (the appview store). */
export function setPopfeedStateBackend(b: PopfeedStateBackend | null): void {
  ST.backend = b;
}

/** The account's state as last checked, or null (never checked). Off: "nothing there". */
export function popfeedState(did: string): PopfeedState | null {
  if (!popfeedReadOn()) return { addedShows: 0, any: false, ratings: false, checkedAt: Date.now() };
  const m = ST.mem.get(did);
  if (m) return m;
  try {
    const d = ST.backend?.get(did) ?? null;
    if (d) ST.mem.set(did, d);
    return d;
  } catch {
    return null;
  }
}

export function stateIsStale(s: PopfeedState | null, now: number = Date.now()): boolean {
  if (!s) return true;
  return now - s.checkedAt > (s.any ? STATE_TTL_MS : STATE_TTL_ABSENT_MS);
}

/**
 * Checks the account again: its Popfeed shelves and reviews (fresh reads)
 * against its own shelf item keys (`ownKeys`, from wherever the caller has
 * them). Concurrent callers share one check.
 */
export async function refreshPopfeedState(agent: Agent, did: string, ownKeys: () => Promise<ReadonlySet<string>>): Promise<PopfeedState> {
  const running = ST.inflight.get(did);
  if (running) return running;
  const p = (async () => {
    count("sources.popfeedChecks");
    const [shelves, ratings, own] = await Promise.all([popfeedLists(agent, did, 0), popfeedRatingsOf(agent, did, 0), ownKeys()]);
    const state: PopfeedState = {
      addedShows: addedShows(own, shelves),
      any: shelves.items.length > 0 || ratings.size > 0,
      ratings: ratings.size > 0,
      checkedAt: Date.now(),
    };
    ST.mem.set(did, state);
    try {
      ST.backend?.set(did, state);
    } catch {
      // the durable copy is an optimisation
    }
    return state;
  })().finally(() => ST.inflight.delete(did));
  ST.inflight.set(did, p);
  return p;
}

/** For checks: forget every cached read and state. */
export function resetSources(): void {
  listsCache.clear();
  ratingsCache.clear();
  ST.mem.clear();
  ST.inflight.clear();
  ST.backend = null;
}
