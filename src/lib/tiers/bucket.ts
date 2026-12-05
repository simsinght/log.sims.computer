/**
 * Per-key token buckets: `capacity` tokens, refilled continuously at
 * `perMinute` per minute. In memory only (a restart refills everyone), and
 * full buckets are dropped so the map holds only keys that spent something.
 *
 * Erasable TS, no imports (Node strip-types).
 */
export interface BucketOptions {
  capacity: number;
  perMinute: number;
  now?: () => number;
}

export function createTokenBuckets(opts: BucketOptions) {
  const now = opts.now ?? Date.now;
  const perMs = opts.perMinute / 60_000;
  const buckets = new Map<string, { tokens: number; at: number }>();

  function level(key: string): number {
    const b = buckets.get(key);
    if (!b) return opts.capacity;
    const t = now();
    const tokens = Math.min(opts.capacity, b.tokens + (t - b.at) * perMs);
    if (tokens >= opts.capacity) {
      buckets.delete(key);
      return opts.capacity;
    }
    b.tokens = tokens;
    b.at = t;
    return tokens;
  }

  return {
    /** Spends one token; false (nothing spent) when the bucket is empty. */
    take(key: string): boolean {
      const tokens = level(key);
      if (tokens < 1) return false;
      buckets.set(key, { tokens: tokens - 1, at: now() });
      return true;
    },
    /** Milliseconds until one token is available (0 when there is one). */
    retryAfterMs(key: string): number {
      const tokens = level(key);
      return tokens >= 1 ? 0 : Math.ceil((1 - tokens) / perMs);
    },
    /** Keys currently below capacity. */
    size(): number {
      return buckets.size;
    },
  };
}
