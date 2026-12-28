/**
 * Reading other apps' records for the signed-in account, where they live
 * (./popfeed.ts maps them): public listRecords of its own repo (no scope),
 * on demand only, cached per account for SOURCE_TTL_MS (no timers, no
 * polling; a change made in Popfeed shows within a minute). Nothing here
 * writes.
 *
 * It also remembers, per account, whether its Popfeed records hold anything
 * tvlog shows (popfeedListsPresent): the appview index holds only tvlog's
 * own records, so list reads for such an account take the PDS path, where
 * the sources are merged (src/lib/appview/service.ts listReadiness).
 *
 * TVLOG_POPFEED=off turns the reading off (then nothing of Popfeed's shows).
 *
 * Erasable TS, relative imports only (loaded under strip-types by the checks
 * through ../atproto/listCopy.ts).
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, listRecords } from "../atproto/write.ts";
import { POPFEED_LIST_COLLECTION, POPFEED_LIST_ITEM_COLLECTION, type KeyedRecord } from "../lists.ts";
import { singleton } from "../singleton.ts";
import { popfeedReadOff } from "../config.ts";
import { POPFEED_REVIEW_COLLECTION, hasPopfeedTvLists, popfeedListRecords, popfeedRatings, type SourceRecord, type SourcedRating } from "./popfeed.ts";

const SOURCE_TTL_MS = 60 * 1000;
const MAX_ACCOUNTS = 500;

export function popfeedReadOn(): boolean {
  return !popfeedReadOff();
}

interface Entry<T> {
  at: number;
  value?: T;
  inflight?: Promise<T>;
}

function cache<T>(name: string) {
  const m = singleton(name, () => new Map<string, Entry<T>>());
  return async (did: string, load: () => Promise<T>): Promise<T> => {
    const e = m.get(did);
    if (e?.value !== undefined && Date.now() - e.at < SOURCE_TTL_MS) return e.value;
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
  };
}

const listsCache = cache<{ lists: SourceRecord[]; items: SourceRecord[] }>("__tvlogPopfeedLists");
const ratingsCache = cache<Map<string, SourcedRating>>("__tvlogPopfeedRatings");
const present = singleton("__tvlogPopfeedPresent", () => new Map<string, boolean>());

// Every record of a collection in the account's public repo (newest key
// first), up to MAX_PAGES pages.
const MAX_PAGES = 500;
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

/** The account's Popfeed shelves and lists as tvlog records (cid ""), cached. */
export async function popfeedLists(agent: Agent, did: string): Promise<{ lists: SourceRecord[]; items: SourceRecord[] }> {
  if (!popfeedReadOn()) return { lists: [], items: [] };
  const r = await listsCache(did, async () => {
    const [lists, items] = await Promise.all([keyed(agent, did, POPFEED_LIST_COLLECTION), keyed(agent, did, POPFEED_LIST_ITEM_COLLECTION)]);
    return popfeedListRecords(did, lists, items, new Date().toISOString());
  });
  present.set(did, hasPopfeedTvLists(r));
  return r;
}

/**
 * Whether the account's Popfeed records hold shelves or lists tvlog shows:
 * true, false, or undefined (not read in this process yet).
 */
export function popfeedListsPresent(did: string): boolean | undefined {
  if (!popfeedReadOn()) return false;
  return present.get(did);
}

/** The account's Popfeed show and season ratings by tvlog rating key, cached. */
export async function popfeedRatingsOf(agent: Agent, did: string): Promise<Map<string, SourcedRating>> {
  if (!popfeedReadOn()) return new Map();
  return ratingsCache(did, async () => popfeedRatings(await keyed(agent, did, POPFEED_REVIEW_COLLECTION)));
}
