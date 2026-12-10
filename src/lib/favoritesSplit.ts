/**
 * The one-time move of an account's legacy season/episode favorites (in
 * at.stim.tv.favorite) to at.stim.tv.favoriteSeason / .favoriteEpisode
 * (src/lib/atproto/favorites.ts migrateLegacyFavorites), started in the
 * background when the owner's own favorites are read.
 *
 *  - Skipped for good once done (account_migrations, FAVORITES_SPLIT_MIGRATION),
 *    and marked done at once when the index shows nothing to move.
 *  - Skipped silently while the session lacks the season/episode grant
 *    (tried again at most every RETRY_MS per process): the records stay
 *    readable where they are meanwhile.
 *  - One run per account at a time; a run is bounded (SPLIT_MAX_PER_RUN)
 *    and idempotent, so a cut-short or partial run is finished by the next.
 */
import type { Agent } from "@atproto/api";
import { getStore } from "@/lib/appview/service";
import { FAVORITES_SPLIT_MIGRATION, migrateLegacyFavorites } from "@/lib/atproto/favorites";
import { inRoot } from "@/lib/rootContext";
import { singleton } from "@/lib/singleton";
import { errName } from "@/lib/errors";

const RETRY_MS = 10 * 60_000;

const S = singleton("__tvlogFavoritesSplit", () => ({
  running: new Set<string>(),
  doneHere: new Set<string>(),
  lastTry: new Map<string, number>(),
}));

export function maybeMoveLegacyFavorites(agent: Agent, did: string): void {
  if (S.doneHere.has(did) || S.running.has(did)) return;
  const last = S.lastTry.get(did);
  if (last !== undefined && Date.now() - last < RETRY_MS) return;
  const store = getStore();
  try {
    if (store?.migrationCompletedAt(did, FAVORITES_SPLIT_MIGRATION) != null) {
      S.doneHere.add(did);
      return;
    }
    if (store?.getAccount(did)?.favoritesIndexedAt != null && !store.hasLegacyFavorites(did)) {
      store.markMigrationDone(did, FAVORITES_SPLIT_MIGRATION, Date.now(), "nothing to move");
      S.doneHere.add(did);
      return;
    }
  } catch {
    // the index can't say: the run below checks the PDS itself
  }
  S.running.add(did);
  S.lastTry.set(did, Date.now());
  void inRoot(async () => {
    try {
      const r = await migrateLegacyFavorites(agent, did);
      if (r.moved > 0) console.info("[favorites] moved legacy season/episode favorites", { moved: r.moved, status: r.status });
      if (r.status === "done") {
        S.doneHere.add(did);
        getStore()?.markMigrationDone(did, FAVORITES_SPLIT_MIGRATION, Date.now(), `moved ${r.moved}`);
      } else if (r.status === "partial") {
        S.lastTry.delete(did);
      }
    } catch (err) {
      console.warn("[favorites] legacy move failed; a later visit tries again", { error: errName(err) });
    } finally {
      S.running.delete(did);
    }
  });
}
