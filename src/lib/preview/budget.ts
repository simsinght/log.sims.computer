/**
 * Resource bounds for link previews: everything here is reachable without a
 * session, on a NAS. Three gates (all in memory; a restart refills them):
 *
 *  - lookups: TMDB misses and profile resolutions made for a preview, one
 *    global bucket (LOOKUP_BURST, LOOKUPS_PER_MIN). Cache hits are free.
 *    Refused → the preview falls back to the generic card.
 *  - cold renders (a card not on disk): a global bucket (RENDER_BURST,
 *    RENDERS_PER_MIN) and one per client IP (IP_BURST, IP_RENDERS_PER_MIN).
 *    Refused → the static default card with a short cache.
 *  - one render at a time; at most QUEUE_MAX waiting, each for at most
 *    QUEUE_WAIT_MS. Past that → the static default card.
 *
 * Only counts are reported (metrics), never who asked.
 * Erasable TS (strip-types); the buckets are src/lib/tiers/bucket.ts.
 */
import { createTokenBuckets } from "../tiers/bucket.ts";

export const LOOKUP_BURST = 30;
export const LOOKUPS_PER_MIN = 60;
// Cold renders run on the main thread (satori + resvg, then the JPEG
// encode): ~215 ms of blocked event loop each on a recent laptop, ~3 s on
// the production server. These bound what an unauthenticated caller can
// make the server spend: at most 3 back to back (~10 s there, in pieces of
// at most ~2.7 s: ./card.tsx yields between render and encode), then 4 a
// minute, ~13 s a minute (~21%) sustained. It was 10 / 30 a minute, i.e. a
// loop blocked back to back without end. A share is one render (the crawlers
// behind it hit the disk cache); a refused one gets the default card for 5
// minutes. A worker thread would lift this (docs/link-previews.md).
export const RENDER_BURST = 3;
export const RENDERS_PER_MIN = 4;
export const IP_BURST = 2;
export const IP_RENDERS_PER_MIN = 2;
export const QUEUE_MAX = 3;
export const QUEUE_WAIT_MS = 8_000;
// Past this many distinct IPs holding a part-spent bucket, new IPs are
// refused (the map can't grow without bound under a spread-out flood).
const IP_KEYS_MAX = 5_000;

export type Refusal = "rate" | "ip" | "queue";

export function createPreviewBudget(opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  const lookups = createTokenBuckets({ capacity: LOOKUP_BURST, perMinute: LOOKUPS_PER_MIN, now });
  const renders = createTokenBuckets({ capacity: RENDER_BURST, perMinute: RENDERS_PER_MIN, now });
  const perIp = createTokenBuckets({ capacity: IP_BURST, perMinute: IP_RENDERS_PER_MIN, now });

  let running = false;
  const waiting: { resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> }[] = [];

  function release(): void {
    const next = waiting.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(true); // the slot passes straight on
    } else {
      running = false;
    }
  }

  return {
    /** One preview lookup that would reach TMDB or the profile service. */
    takeLookup(): boolean {
      return lookups.take("all");
    },

    /** May this client start a cold render? (Spends a token from each bucket when yes.) */
    admitRender(ip: string): Refusal | null {
      if (perIp.size() >= IP_KEYS_MAX) return "ip";
      if (perIp.retryAfterMs(ip) > 0) return "ip";
      if (!renders.take("all")) return "rate";
      perIp.take(ip);
      return null;
    },

    /**
     * Runs `fn` in the single render slot, waiting behind at most QUEUE_MAX
     * others for at most QUEUE_WAIT_MS. Resolves { ok: false } (fn not run)
     * when the queue is full or the wait ran out.
     */
    async withSlot<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
      if (running) {
        if (waiting.length >= QUEUE_MAX) return { ok: false };
        const got = await new Promise<boolean>((resolve) => {
          const entry = {
            resolve,
            timer: setTimeout(() => {
              const i = waiting.indexOf(entry);
              if (i >= 0) waiting.splice(i, 1);
              resolve(false);
            }, QUEUE_WAIT_MS),
          };
          waiting.push(entry);
        });
        if (!got) return { ok: false };
      } else {
        running = true;
      }
      try {
        return { ok: true, value: await fn() };
      } finally {
        release();
      }
    },

    /** For metrics/tests. */
    state(): { running: boolean; waiting: number; ipKeys: number } {
      return { running, waiting: waiting.length, ipKeys: perIp.size() };
    },
  };
}

export type PreviewBudget = ReturnType<typeof createPreviewBudget>;
