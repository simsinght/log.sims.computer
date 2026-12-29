/**
 * The show page's Wikipedia link: a show's Wikidata id (from the cached TMDB
 * show detail) → its English Wikipedia article, by one Wikidata request,
 * cached for weeks. Rules in ./showLinks.ts.
 *
 *   memory   a small Map, so a page render's check is synchronous-fast
 *   disk     `show-links.sqlite` under TVLOG_DATA_DIR (the TMDB cache's
 *            store module: same key/JSON/fetched_at table, its own file;
 *            no user data, deletable at any time)
 *   Wikidata one GET per item per cache period, through guardedGetJson
 *            (public-address pinning, no redirects, 3 s timeout, 64 KB cap,
 *            the generic `tvlog` User-Agent), run in the server's root async
 *            context and shared by concurrent callers.
 *
 * Found and "no article" answers are kept 30 days, a failure 1 day; a failure
 * renders no link. No timers: the file is swept when opened and every 500
 * writes. Counters only (no titles, ids or URLs in logs or metrics).
 */
import path from "node:path";
import { dataDir } from "@/lib/durableStore";
import { openOrRecreateCacheStore, type CacheStore } from "@/lib/tmdbCache/store";
import { guardedGetJson } from "@/lib/net/safeFetch";
import { inRoot } from "@/lib/rootContext";
import { singleton } from "@/lib/singleton";
import { addMsSince, count, msStart } from "@/lib/metrics/counters";
import {
  LOOKUP_MAX_BYTES,
  LOOKUP_TIMEOUT_MS,
  MAX_AGE_MS,
  decodeEntry,
  encodeEntry,
  entryFromWikidata,
  isFresh,
  linkCacheKey,
  parseWikidataId,
  wikidataLookupUrl,
  type LinkEntry,
} from "@/lib/showLinks";

const MEMORY_MAX = 5_000;
const SWEEP_EVERY_WRITES = 500;
const MAX_ROWS = 50_000;
const MAX_BYTES = 10 * 1024 * 1024;

interface State {
  store: CacheStore | null;
  memory: Map<string, { entry: LinkEntry; fetchedAt: number }>;
  inflight: Map<string, Promise<string | null>>;
  writes: number;
}

function errCode(err: unknown): string {
  const e = err as { name?: string; code?: string; status?: number };
  return [e?.name, e?.code, e?.status].filter((x) => x !== undefined && x !== "").join(":") || "unknown";
}

function sweep(store: CacheStore): void {
  try {
    store.pruneFetchedBefore(Date.now() - MAX_AGE_MS);
    store.evictLru(MAX_ROWS, MAX_BYTES);
  } catch (err) {
    console.error("[show-links] sweep failed", { error: errCode(err) });
  }
}

function state(): State {
  return singleton("__tvlogShowLinks", (): State => {
    let store: CacheStore | null = null;
    const dir = dataDir();
    if (dir) {
      try {
        store = openOrRecreateCacheStore(path.join(dir, "show-links.sqlite")).store;
        sweep(store);
      } catch (err) {
        console.error("[show-links] cache file failed to open; memory only", { error: errCode(err) });
      }
    }
    return { store, memory: new Map(), inflight: new Map(), writes: 0 };
  });
}

function remember(s: State, key: string, entry: LinkEntry, fetchedAt: number): void {
  if (s.memory.size >= MEMORY_MAX) s.memory.clear();
  s.memory.set(key, { entry, fetchedAt });
}

/** A fresh cached entry (memory, else disk), or null. */
function cachedEntry(s: State, qid: string): LinkEntry | null {
  const key = linkCacheKey(qid);
  const now = Date.now();
  const hot = s.memory.get(key);
  if (hot && isFresh(hot.entry, hot.fetchedAt, now)) return hot.entry;
  if (!s.store) return null;
  try {
    const row = s.store.get(key);
    const entry = row ? decodeEntry(row.json) : null;
    if (row && entry && isFresh(entry, row.fetchedAt, now)) {
      remember(s, key, entry, row.fetchedAt);
      return entry;
    }
  } catch (err) {
    console.error("[show-links] disk read failed", { error: errCode(err) });
  }
  return null;
}

function store(s: State, qid: string, entry: LinkEntry): void {
  const key = linkCacheKey(qid);
  const at = Date.now();
  remember(s, key, entry, at);
  if (!s.store) return;
  try {
    s.store.put(key, encodeEntry(entry), at);
    if (++s.writes % SWEEP_EVERY_WRITES === 0) sweep(s.store);
  } catch (err) {
    console.error("[show-links] disk write failed", { error: errCode(err) });
  }
}

function urlOf(entry: LinkEntry): string | null {
  return entry.outcome === "found" ? entry.url : null;
}

/**
 * What the cache already says, without any request: the article URL, null
 * for "no link" (no article, or a recent failure), undefined when it doesn't
 * know (never looked up, or expired).
 */
export function cachedWikipediaUrl(wikidataId: string): string | null | undefined {
  const qid = parseWikidataId(wikidataId);
  if (!qid) return null;
  const entry = cachedEntry(state(), qid);
  if (!entry) {
    count("showLinks.cacheMisses");
    return undefined;
  }
  count("showLinks.cacheHits");
  return urlOf(entry);
}

async function lookUp(s: State, qid: string): Promise<string | null> {
  count("showLinks.lookups");
  const started = msStart();
  let entry: LinkEntry;
  try {
    const payload = await guardedGetJson(wikidataLookupUrl(qid), {
      name: "Wikidata",
      timeoutMs: LOOKUP_TIMEOUT_MS,
      maxBytes: LOOKUP_MAX_BYTES,
    });
    entry = entryFromWikidata(payload, qid);
  } catch (err) {
    console.warn("[show-links] Wikidata lookup failed", { error: errCode(err) });
    entry = { outcome: "failed" };
  } finally {
    addMsSince("showLinks.lookupMs", started);
  }
  count(
    entry.outcome === "found"
      ? "showLinks.found"
      : entry.outcome === "none"
        ? "showLinks.none"
        : "showLinks.lookupFailures",
  );
  store(s, qid, entry);
  return urlOf(entry);
}

/**
 * The article URL for a Wikidata id, null when there is none. Answers from
 * the cache when it can; otherwise makes the one Wikidata request (shared by
 * concurrent callers, outside the render's async context so it finishes and
 * is cached even if the page is gone). Never rejects. Signed-in renders only.
 */
export function resolveWikipediaUrl(wikidataId: string): Promise<string | null> {
  const qid = parseWikidataId(wikidataId);
  if (!qid) return Promise.resolve(null);
  const s = state();
  const entry = cachedEntry(s, qid);
  if (entry) return Promise.resolve(urlOf(entry));
  const running = s.inflight.get(qid);
  if (running) return running;
  const p = inRoot(() => lookUp(s, qid)).finally(() => s.inflight.delete(qid));
  s.inflight.set(qid, p);
  return p;
}
