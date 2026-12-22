/**
 * Fills the appview's show metadata (src/lib/appview/showMetaStore.ts) for
 * the shows an account has logged that it doesn't hold yet: the genre
 * filter's one-time catch-up for an account whose shows were logged before
 * genres were kept (or whose details were only ever hot-cached).
 *
 * Bounded and on demand: runs only when a genre list or genre filter is asked
 * for, never on a timer; one run per account at a time (later callers join
 * it); at most MAX_SHOWS shows a run; every lookup through the process-wide
 * TMDB queue (historyLookups: MAX_IN_FLIGHT at once, cache-first, `shared`
 * so it never spends a guest's allowance). The caller waits up to `budgetMs`
 * and gets what is there; the run finishes in the background.
 */
import type { Store } from "@/lib/appview/store";
import { historyShowDetail } from "@/lib/historyLookups";
import { count } from "@/lib/metrics/counters";
import { singleton } from "@/lib/singleton";

export const MAX_SHOWS = 2000;
export const DEFAULT_BUDGET_MS = 4000;

const S = singleton("__tvlogShowMetaFill", () => ({ running: new Map<string, Promise<number>>() }));

async function fill(store: Store, did: string): Promise<number> {
  const missing = store.showsMissingMeta(did, MAX_SHOWS);
  if (missing.length === 0) return 0;
  count("showMeta.fillRuns");
  let filled = 0;
  await Promise.all(
    missing.map(async (id) => {
      try {
        const d = await historyShowDetail(id);
        store.putShowMeta(id, d, Date.now());
        filled++;
      } catch (err) {
        // A show TMDB doesn't know: held with no genres, so it isn't asked again.
        if ((err as { upstream?: number })?.upstream === 404) {
          store.putShowMeta(id, { genres: [], originalLanguage: null, originCountry: [] }, Date.now());
        }
      }
    }),
  );
  count("showMeta.filled", filled);
  return filled;
}

/** Makes sure `did`'s shows have metadata, waiting at most `budgetMs`. Never throws. */
export async function ensureShowMeta(store: Store, did: string, budgetMs = DEFAULT_BUDGET_MS): Promise<void> {
  let run = S.running.get(did);
  if (!run) {
    run = fill(store, did)
      .catch(() => 0)
      .finally(() => S.running.delete(did));
    S.running.set(did, run);
  }
  await Promise.race([run, new Promise((r) => setTimeout(r, budgetMs))]);
}
