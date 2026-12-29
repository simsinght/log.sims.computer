/**
 * Two-tier cache in front of every cached TMDB API call (src/lib/tmdb.ts).
 *
 *   hot tier   the per-call in-memory Maps in tmdb.ts, holding the derived
 *              objects pages use; a hit is synchronous-fast.
 *   disk tier  ./store.ts — raw TMDB JSON by normalized request path, in a
 *              disposable SQLite file under TVLOG_DATA_DIR, so a restart or
 *              deploy starts warm and known shows still render while TMDB is
 *              slow or down.
 *
 * `memo` is the one choke point: memory → disk → TMDB, de-duplicating
 * concurrent identical requests. Freshness per path is in POLICIES. Within a
 * response's grace window it is served at once and refreshed in the
 * background (stale-while-revalidate); past it the request waits for TMDB,
 * and if TMDB fails (network, timeout, 429, 5xx — anything but a 404) an
 * older copy up to HARD_MAX_AGE_MS is served instead.
 *
 * Disabled (no TVLOG_DATA_DIR, or the file won't open): no disk tier and the
 * hot tier never expires — exactly the app's original in-memory behaviour.
 * Every disk failure is soft: logged by error code, treated as a miss.
 *
 * Erasable TS + relative imports only (scripts/tmdb-cache-check.ts loads it
 * under Node's strip-types). Never sees the API key: tmdb.ts's fetcher adds it.
 */
import type { CacheStore } from "./store.ts";

/**
 * Entries per hot map (each call kind has its own: show details, season
 * listings, ...). Least recently used out first; a miss is then a disk read
 * and a derive (~1 ms), not a TMDB request. Sized so one account's whole
 * history (the test account: 156 shows, 443 seasons) stays hot.
 */
export const HOT_MAX = 3000;

/** Sets `k` as the most recently used entry of `map`, dropping the least recently used past `max`. */
export function hotSet<K, V>(map: Map<K, V>, k: K, v: V, max = HOT_MAX): void {
  map.delete(k);
  map.set(k, v);
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * TMDB's terms cap caching at 6 months; nothing is kept past this. Also the
 * oldest copy ever served when TMDB is failing.
 */
export const HARD_MAX_AGE_MS = 30 * DAY;
// Bounds on the file (gzipped bodies; ~5–60 KB each).
export const MAX_ROWS = 20_000;
export const MAX_BYTES = 50 * 1024 * 1024;
const SWEEP_EVERY_MS = 6 * HOUR;
// Timeouts for one TMDB request: shorter when a stale copy could stand in.
export const TIMEOUT_MS = 10_000;
export const TIMEOUT_WITH_FALLBACK_MS = 4_000;
// After TMDB fails, requests that have a stale copy skip TMDB for this long
// (so a TMDB outage costs one timeout, not one per page).
export const CIRCUIT_OPEN_MS = 30_000;

export interface Policy {
  // Served as-is up to this age.
  freshMs: number;
  // Then served at once while a background refresh runs, up to fresh + grace.
  graceMs: number;
}

/**
 * Requests kept on disk past HARD_MAX_AGE_MS: the sweep prunes their rows
 * (matched by SQL LIKE on the key) only after `maxAgeMs`, within TMDB's
 * 6-month cap. Their policy's fresh + grace may then run that long.
 */
export const LONG_LIVED: { like: string; maxAgeMs: number }[] = [
  // A show's logos and posters (tv-images below): they hardly ever change.
  { like: "/tv/%/images?%", maxAgeMs: 180 * DAY },
];

/**
 * Freshness by request shape (first match wins). Paths not listed (search)
 * are never persisted. The hot tier's own expiry follows the same windows.
 */
export const POLICIES: { pattern: RegExp; name: string; policy: Policy }[] = [
  // Show detail: seasons, last_episode_to_air — changes when episodes air.
  // Fetched with external_ids appended (tmdb.ts showDetailPath); the bare
  // path is what rows cached before that carry.
  { name: "tv", pattern: /^\/tv\/\d+(\?append_to_response=external_ids)?$/, policy: { freshMs: 12 * HOUR, graceMs: 12 * HOUR } },
  // A season's episode list: new episodes, air dates, stills.
  { name: "season", pattern: /^\/tv\/\d+\/season\/\d+$/, policy: { freshMs: 12 * HOUR, graceMs: 12 * HOUR } },
  // One episode (+ credits): settles once aired.
  {
    name: "episode",
    pattern: /^\/tv\/\d+\/season\/\d+\/episode\/\d+(\?append_to_response=credits)?$/,
    policy: { freshMs: 24 * HOUR, graceMs: 24 * HOUR },
  },
  // A show's title logos and textless posters (src/lib/showLogo.ts),
  // fetched only by the show and episode pages, per show: they hardly ever
  // change.
  // The key carries the languages asked for (`en,<original>,null`; the
  // commas are encoded in the key).
  {
    name: "tv-images",
    pattern: /^\/tv\/\d+\/images\?include_image_language=[A-Za-z0-9%,]+$/,
    // A month fresh, then served while refreshed for up to five more (kept
    // on disk that long: LONG_LIVED).
    policy: { freshMs: 30 * DAY, graceMs: 150 * DAY },
  },
  // A show's (or one season's) cast and crew.
  {
    name: "tv-credits",
    pattern: /^\/tv\/\d+(\/season\/\d+)?\/aggregate_credits$/,
    policy: { freshMs: 3 * DAY, graceMs: 3 * DAY },
  },
  { name: "movie", pattern: /^\/movie\/\d+(\?append_to_response=credits)?$/, policy: { freshMs: 3 * DAY, graceMs: 3 * DAY } },
  {
    name: "person",
    pattern: /^\/person\/\d+(\?append_to_response=combined_credits)?$/,
    policy: { freshMs: 3 * DAY, graceMs: 3 * DAY },
  },
  { name: "credit", pattern: /^\/credit\/[A-Za-z0-9]+$/, policy: { freshMs: 3 * DAY, graceMs: 3 * DAY } },
  // A show's TMDB recommendations (the home's Discover row, "more like what
  // you watch"): the same list for every viewer, slow to change.
  { name: "tv-recs", pattern: /^\/tv\/\d+\/recommendations$/, policy: { freshMs: 3 * DAY, graceMs: 3 * DAY } },
  // The week's trending shows (the home's Discover row): one list for every
  // viewer, which TMDB recomputes daily. Refreshed in the background after
  // 6 h; past a day the next request waits for TMDB, and if TMDB fails the
  // last copy stands in (up to HARD_MAX_AGE_MS).
  { name: "trending-tv", pattern: /^\/trending\/tv\/week$/, policy: { freshMs: 6 * HOUR, graceMs: 18 * HOUR } },
];

export function policyFor(key: string): Policy | null {
  for (const p of POLICIES) if (p.pattern.test(key)) return p.policy;
  return null;
}

// Query parameters that must never reach a key (or a log line).
const SECRET_PARAMS = new Set(["api_key", "access_token", "session_id", "guest_session_id", "token"]);

/**
 * The cache key for a TMDB API request: its path (without the /3 version
 * prefix when given a full URL) plus its query parameters minus credentials,
 * sorted. `/tv/1?b=2&a=1&api_key=x` → `/tv/1?a=1&b=2`.
 */
export function cacheKey(pathOrUrl: string): string {
  const u = new URL(pathOrUrl, "https://api.themoviedb.org/3/");
  let p = u.pathname;
  if (/^https?:/i.test(pathOrUrl)) p = p.replace(/^\/3(?=\/)/, "");
  const params = [...u.searchParams]
    .filter(([k]) => !SECRET_PARAMS.has(k.toLowerCase()))
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  return params.length ? `${p}?${new URLSearchParams(params).toString()}` : p;
}

/** A key with ids masked, for logs: `/tv/1396/season/2` → `/tv/:id/season/:id`. */
export function keyShape(key: string): string {
  return key
    .replace(/\?.*$/, "")
    .replace(/\/credit\/[^/]+/, "/credit/:id")
    .replace(/\/\d+/g, "/:id");
}

/** A hot-tier entry: the derived value plus when its TMDB response was fetched. */
export interface Hot<T> {
  value: T;
  fetchedAt: number;
  freshUntil: number;
}

interface Loaded {
  raw: unknown;
  fetchedAt: number;
  // "grace": a disk copy past fresh but within grace — refresh in background.
  // "error": an old copy served because TMDB failed.
  stale: false | "grace" | "error";
}

export interface CacheStats {
  enabled: boolean;
  disabledReason?: string;
  rows?: number;
  approxBytes?: number;
  hits: { memory: number; disk: number };
  misses: number;
  fetches: number;
  fetchErrors: number;
  staleServed: { revalidating: number; onError: number };
  backgroundRefreshes: number;
  storeErrors: number;
  notAdmitted: number;
}

export interface TmdbCacheOptions {
  store: CacheStore | null;
  disabledReason?: string;
  /** One TMDB request (adds the key, logs it). Throws on failure; a 404 sets `upstream: 404`. */
  fetchRaw: (path: string, timeoutMs: number) => Promise<unknown>;
  now?: () => number;
  /** Runs background work outside the request's async context. */
  detached?: <R>(fn: () => R) => R;
  log?: (level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;
  /** Sweep at start and every SWEEP_EVERY_MS (off in tests). */
  sweepTimer?: boolean;
  limits?: { maxRows?: number; maxBytes?: number };
  /**
   * Asked before a request's own TMDB fetch (a miss; never for a background
   * refresh or for joining a fetch already in flight). Throwing refuses the
   * fetch without counting as a TMDB failure: an older copy is served when
   * there is one, otherwise the error reaches the caller. Used for the guest
   * lookup limit (src/lib/tiers).
   */
  admit?: () => Promise<void> | void;
}

export type TmdbCache = ReturnType<typeof createTmdbCache>;

export interface MemoOptions {
  /**
   * The same response for every viewer (not a lookup this viewer asked for,
   * e.g. the trending list): its fetch never asks opts.admit, so it neither
   * spends nor is refused by a guest's lookup allowance.
   */
  shared?: boolean;
  /**
   * With `shared`: asked instead of opts.admit before this call's own TMDB
   * fetch (a miss), under the same rules (throwing refuses the fetch; an
   * older copy stands in when there is one). Link previews use it for their
   * own small budget, so signed-out crawlers can't spend guests' or anyone's
   * allowance, and a crawler storm is capped on its own.
   */
  admit?: () => Promise<void> | void;
  /**
   * Only what the cache already holds (memory, else disk, up to the hard max
   * age, stale or not): never a TMDB request, not even a background refresh.
   * A miss throws TmdbNotCached. For signed-out renders (link previews of
   * notes), which must not reach TMDB.
   */
  cacheOnly?: boolean;
}

/** A cacheOnly read the cache can't answer. */
export class TmdbNotCached extends Error {
  constructor() {
    super("not cached");
    this.name = "TmdbNotCached";
  }
}

function errCode(err: unknown): string {
  const e = err as { code?: string; name?: string; upstream?: number; errcode?: number; message?: string };
  // tmdb.ts's TmdbError messages are fixed strings ("TMDB request failed
  // (timeout)"); any other error's message could echo a URL, so never logged.
  const reason = e?.name === "TmdbError" ? e.message?.match(/\(([^)]*)\)$/)?.[1] : undefined;
  return (
    [e?.name, e?.code, e?.errcode, e?.upstream ?? reason].filter((x) => x !== undefined && x !== "").join(":") ||
    "unknown"
  );
}

/** Errors a stale copy may stand in for: everything except "not found". */
export function isStaleable(err: unknown): boolean {
  return (err as { upstream?: number })?.upstream !== 404;
}

export function createTmdbCache(opts: TmdbCacheOptions) {
  const now = opts.now ?? Date.now;
  const detached = opts.detached ?? (<R>(fn: () => R): R => fn());
  const log =
    opts.log ??
    ((level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) =>
      console[level](`[tmdb-cache] ${msg}`, fields ?? ""));
  const maxRows = opts.limits?.maxRows ?? MAX_ROWS;
  const maxBytes = opts.limits?.maxBytes ?? MAX_BYTES;
  let store = opts.store;
  const enabled = store !== null;

  const stats = {
    memHits: 0,
    diskHits: 0,
    misses: 0,
    fetches: 0,
    fetchErrors: 0,
    staleRevalidating: 0,
    staleOnError: 0,
    backgroundRefreshes: 0,
    storeErrors: 0,
    notAdmitted: 0,
  };
  // In-flight TMDB requests by key: concurrent identical requests share one.
  const inflight = new Map<string, Promise<Loaded>>();
  let circuitOpenUntil = 0;

  // Rate-limit repeated log lines (an outage would otherwise log per page).
  const lastLogged = new Map<string, number>();
  function logOnce(level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>): void {
    const id = `${msg}|${JSON.stringify(fields ?? {})}`;
    const t = now();
    if ((lastLogged.get(id) ?? -Infinity) > t - MINUTE) return;
    lastLogged.set(id, t);
    if (lastLogged.size > 500) lastLogged.clear();
    log(level, msg, fields);
  }

  function storeFailed(op: string, err: unknown): void {
    stats.storeErrors++;
    logOnce("error", `disk ${op} failed; continuing without it`, { error: errCode(err) });
  }

  function diskGet(key: string): { raw: unknown; fetchedAt: number } | null {
    if (!store) return null;
    try {
      const row = store.get(key);
      if (!row) return null;
      return { raw: JSON.parse(row.json), fetchedAt: row.fetchedAt };
    } catch (err) {
      storeFailed("read", err);
      return null;
    }
  }

  function diskPut(key: string, raw: unknown, fetchedAt: number): void {
    if (!store || !policyFor(key)) return;
    try {
      store.put(key, JSON.stringify(raw), fetchedAt);
    } catch (err) {
      storeFailed("write", err);
    }
  }

  function diskTouch(key: string): void {
    if (!store) return;
    try {
      store.touch(key, now());
    } catch (err) {
      storeFailed("touch", err);
    }
  }

  /** One TMDB request for `path`, shared by concurrent callers; writes the disk tier. */
  function fetchNet(path: string, key: string, timeoutMs: number): Promise<Loaded> {
    const running = inflight.get(key);
    if (running) return running;
    const p = (async (): Promise<Loaded> => {
      try {
        stats.fetches++;
        const raw = await opts.fetchRaw(path, timeoutMs);
        const fetchedAt = now();
        diskPut(key, raw, fetchedAt);
        return { raw, fetchedAt, stale: false };
      } catch (err) {
        stats.fetchErrors++;
        if (isStaleable(err)) circuitOpenUntil = now() + CIRCUIT_OPEN_MS;
        throw err;
      }
    })().finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  }

  /**
   * A background refresh, outside the request's async context. Null while
   * TMDB is failing (the stale copy keeps being served; a later request
   * retries).
   */
  function refresh(path: string, key: string): Promise<Loaded> | null {
    const running = inflight.get(key);
    if (running) return running;
    if (now() < circuitOpenUntil) return null;
    stats.backgroundRefreshes++;
    return detached(() => fetchNet(path, key, TIMEOUT_MS));
  }

  /** opts.admit for a fetch this request would start (joining one in flight is free). */
  async function admit(key: string, shared: boolean, own?: () => Promise<void> | void): Promise<void> {
    const gate = shared ? own : opts.admit;
    if (!gate || inflight.has(key)) return;
    try {
      await gate();
    } catch (err) {
      stats.notAdmitted++;
      throw err;
    }
  }

  /** Disk, then TMDB, with stale-on-error. Throws what TMDB threw when there is no copy. */
  async function load(path: string, key: string, shared = false, own?: () => Promise<void> | void): Promise<Loaded> {
    const policy = store ? policyFor(key) : null;
    if (!policy) {
      await admit(key, shared, own);
      return fetchNet(path, key, TIMEOUT_MS);
    }
    const row = diskGet(key);
    const t = now();
    if (row) {
      const age = t - row.fetchedAt;
      if (age < policy.freshMs) {
        stats.diskHits++;
        diskTouch(key);
        return { ...row, stale: false };
      }
      if (age < policy.freshMs + policy.graceMs) {
        stats.staleRevalidating++;
        diskTouch(key);
        return { ...row, stale: "grace" };
      }
    }
    const fallback = row && t - row.fetchedAt < HARD_MAX_AGE_MS ? row : null;
    if (fallback && t < circuitOpenUntil) {
      stats.staleOnError++;
      logOnce("warn", "TMDB recently failed; serving cached copy", { path: keyShape(key) });
      return { ...fallback, stale: "error" };
    }
    try {
      await admit(key, shared, own);
    } catch (err) {
      // Not a TMDB failure: no circuit, no error count; an old copy will do.
      if (fallback) {
        stats.staleOnError++;
        return { ...fallback, stale: "error" };
      }
      throw err;
    }
    stats.misses++;
    try {
      return await fetchNet(path, key, fallback ? TIMEOUT_WITH_FALLBACK_MS : TIMEOUT_MS);
    } catch (err) {
      if (fallback && isStaleable(err)) {
        stats.staleOnError++;
        logOnce("warn", "TMDB failed; serving cached copy", { path: keyShape(key), error: errCode(err) });
        return { ...fallback, stale: "error" };
      }
      throw err;
    }
  }

  function hotEntry<T>(value: T, key: string, fetchedAt: number, servedOnError = false): Hot<T> {
    const policy = enabled ? policyFor(key) : null;
    if (!policy) return { value, fetchedAt, freshUntil: Infinity };
    // A copy served because TMDB failed: keep answering from memory until
    // the circuit closes, then try TMDB again.
    if (servedOnError) return { value, fetchedAt, freshUntil: now() + CIRCUIT_OPEN_MS };
    return { value, fetchedAt, freshUntil: fetchedAt + policy.freshMs };
  }

  function refreshInto<K, T>(map: Map<K, Hot<T>>, k: K, path: string, key: string, derive: (raw: unknown) => T): void {
    refresh(path, key)
      ?.then((l) => hotSet(map, k, hotEntry(derive(l.raw), key, l.fetchedAt)))
      .catch((err) => logOnce("warn", "background refresh failed", { path: keyShape(key), error: errCode(err) }));
  }

  /**
   * The choke point. `map`/`k` is the call's hot tier, `path` its TMDB
   * request, `derive` turns the raw response into what the map holds (it may
   * seed other maps). Returns what the original code returned.
   */
  async function memo<K, T>(
    map: Map<K, Hot<T>>,
    k: K,
    path: string,
    derive: (raw: unknown) => T,
    memoOpts: MemoOptions = {},
  ): Promise<T> {
    const key = cacheKey(path);
    const hot = map.get(k);
    const t = now();
    if (memoOpts.cacheOnly) {
      if (hot && t - hot.fetchedAt < HARD_MAX_AGE_MS) {
        stats.memHits++;
        hotSet(map, k, hot);
        return hot.value;
      }
      const row = enabled ? diskGet(key) : null;
      if (row && t - row.fetchedAt < HARD_MAX_AGE_MS) {
        stats.diskHits++;
        const value = derive(row.raw);
        if (!hot) hotSet(map, k, hotEntry(value, key, row.fetchedAt));
        return value;
      }
      throw new TmdbNotCached();
    }
    if (hot) {
      if (t < hot.freshUntil) {
        stats.memHits++;
        hotSet(map, k, hot); // most recently used
        return hot.value;
      }
      const policy = policyFor(key);
      if (policy && t < hot.fetchedAt + policy.freshMs + policy.graceMs) {
        stats.staleRevalidating++;
        refreshInto(map, k, path, key, derive);
        return hot.value;
      }
    }
    let loaded: Loaded;
    try {
      loaded = await load(path, key, memoOpts.shared === true, memoOpts.admit);
    } catch (err) {
      // The hot copy can stand in too (e.g. the disk tier failed to write it).
      if (hot && isStaleable(err) && t - hot.fetchedAt < HARD_MAX_AGE_MS) {
        stats.staleOnError++;
        logOnce("warn", "TMDB failed; serving in-memory copy", { path: keyShape(key), error: errCode(err) });
        return hot.value;
      }
      throw err;
    }
    // A newer hot entry may have landed while this one waited.
    const current = map.get(k);
    if (current && current.fetchedAt > loaded.fetchedAt) return current.value;
    const value = derive(loaded.raw);
    hotSet(map, k, hotEntry(value, key, loaded.fetchedAt, loaded.stale === "error"));
    if (loaded.stale === "grace") refreshInto(map, k, path, key, derive);
    return value;
  }

  /** Memory-less read through the disk tier (for callers with their own cache). */
  async function loadRaw(path: string): Promise<unknown> {
    const key = cacheKey(path);
    const loaded = await load(path, key);
    if (loaded.stale === "grace") {
      refresh(path, key)?.catch((err) =>
        logOnce("warn", "background refresh failed", { path: keyShape(key), error: errCode(err) }),
      );
    }
    return loaded.raw;
  }

  /** Drops rows past the hard max age, then least-recently-used rows over the limits. */
  function sweep(): { pruned: number; evicted: number } {
    if (!store) return { pruned: 0, evicted: 0 };
    try {
      let pruned = store.pruneFetchedBefore(now() - HARD_MAX_AGE_MS, { notLike: LONG_LIVED.map((l) => l.like) });
      for (const l of LONG_LIVED) pruned += store.pruneFetchedBefore(now() - l.maxAgeMs, { like: l.like });
      const evicted = store.evictLru(maxRows, maxBytes);
      if (pruned || evicted) log("info", "sweep", { pruned, evicted, ...store.totals() });
      return { pruned, evicted };
    } catch (err) {
      storeFailed("sweep", err);
      return { pruned: 0, evicted: 0 };
    }
  }

  function getStats(): CacheStats {
    const base = {
      hits: { memory: stats.memHits, disk: stats.diskHits },
      misses: stats.misses,
      fetches: stats.fetches,
      fetchErrors: stats.fetchErrors,
      staleServed: { revalidating: stats.staleRevalidating, onError: stats.staleOnError },
      backgroundRefreshes: stats.backgroundRefreshes,
      storeErrors: stats.storeErrors,
      notAdmitted: stats.notAdmitted,
    };
    if (!store) return { enabled: false, disabledReason: opts.disabledReason ?? "disabled", ...base };
    let totals: { rows: number; bytes: number } | null = null;
    try {
      totals = store.totals();
    } catch (err) {
      storeFailed("stats", err);
    }
    return { enabled: true, rows: totals?.rows, approxBytes: totals?.bytes, ...base };
  }

  if (store && opts.sweepTimer) {
    detached(() => {
      sweep();
      const timer = setInterval(sweep, SWEEP_EVERY_MS);
      timer.unref?.();
    });
  }

  return {
    enabled,
    memo,
    loadRaw,
    sweep,
    stats: getStats,
    /** Tests: drop the disk tier as if it had failed to open. */
    _closeStore(): void {
      try {
        store?.close();
      } catch {
        // ignore
      }
      store = null;
    },
  };
}
