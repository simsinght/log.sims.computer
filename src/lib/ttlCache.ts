/**
 * A small in-memory cache whose entries go stale after a time: the shape the
 * process's look-up caches (display names, DID documents, follow lists,
 * probes) share.
 *
 * - An entry is fresh while `now - storedAt < ttl` (the cache's `ttlMs`, or
 *   the one passed to `set` for that entry).
 * - With `max`, a `set` on a full cache first drops the oldest-inserted entry
 *   (insertion order; re-setting a key keeps its place).
 * - A stale entry stays until it is replaced, evicted or deleted: `peek`
 *   returns it, for callers that fall back on a last good answer.
 *
 * Values must not be `undefined` (that means "no entry"). Process-wide
 * caches wrap this in singleton() (./singleton.ts). No imports.
 */
export interface TtlCache<K, V> {
  /** The value while fresh, else undefined. */
  get(key: K, now?: number): V | undefined;
  /** The value, fresh or stale. */
  peek(key: K): V | undefined;
  /** Stores `value` (fresh for `ttlMs`, default the cache's) and returns it. */
  set(key: K, value: V, ttlMs?: number): V;
  delete(key: K): boolean;
  readonly size: number;
}

interface Entry<V> {
  at: number;
  ttl: number;
  value: V;
}

export function ttlCache<K, V>(opts: { ttlMs: number; max?: number }): TtlCache<K, V> {
  const map = new Map<K, Entry<V>>();
  return {
    get(key, now = Date.now()) {
      const e = map.get(key);
      return e && now - e.at < e.ttl ? e.value : undefined;
    },
    peek(key) {
      return map.get(key)?.value;
    },
    set(key, value, ttlMs = opts.ttlMs) {
      if (opts.max !== undefined && map.size >= opts.max) map.delete(map.keys().next().value as K);
      map.set(key, { at: Date.now(), ttl: ttlMs, value });
      return value;
    },
    delete(key) {
      return map.delete(key);
    },
    get size() {
      return map.size;
    },
  };
}
