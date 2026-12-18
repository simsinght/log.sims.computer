/**
 * Reads of the favorites index (favorites: at.stim.tv.favorite /
 * .favoriteSeason / .favoriteEpisode, one row per record; schema v6, v13).
 * Rows are written only by record indexing (./recordsStore.ts). Mixed into
 * the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import type { Favorite, FavoriteKind } from "../favorites.ts";
import type { Q } from "./storeRows.ts";

/**
 * A favorites row (alias f) that isn't a legacy record whose moved copy is
 * already indexed (mid-migration both exist; the new one is shown).
 */
const NOT_SUPERSEDED = `NOT (f.collection = 'at.stim.tv.favorite' AND f.kind != 'show' AND EXISTS (
  SELECT 1 FROM favorites n WHERE n.did = f.did AND n.rkey = f.rkey AND n.collection != 'at.stim.tv.favorite'))`;

export function favoritesStore(q: Q) {
  return {
    /**
     * The account's favorites in display order (src/lib/favorites.ts byOrder:
     * positioned first by position, then newest first), optionally of one
     * kind and/or only the first `limit` (favorites_by_kind).
     */
    favorites(did: string, opts: { kind?: FavoriteKind; limit?: number } = {}): Favorite[] {
      const where = opts.kind ? "f.did = ? AND f.kind = ?" : "f.did = ?";
      const args: (string | number)[] = opts.kind ? [did, opts.kind] : [did];
      const limit = opts.limit === undefined || !Number.isFinite(opts.limit) ? -1 : Math.max(0, Math.trunc(opts.limit));
      const rows = q(
        `SELECT f.collection, f.rkey, f.tmdb_id, f.season, f.episode, f.title, f.poster_url, f.created_at,
           f.created_ms, f.position
         FROM favorites f WHERE ${where} AND ${NOT_SUPERSEDED}
         ORDER BY f.position IS NULL, f.position, f.created_ms DESC, f.rkey LIMIT ?`,
      ).all(...args, limit);
      return rows.map((r) => ({
        collection: r.collection as string,
        rkey: r.rkey as string,
        tmdbId: Number(r.tmdb_id),
        season: (r.season as number | null) ?? null,
        episode: (r.episode as number | null) ?? null,
        title: (r.title as string | null) ?? null,
        posterUrl: (r.poster_url as string | null) ?? null,
        createdAt: r.created_at as string,
        createdMs: Number(r.created_ms),
        position: (r.position as string | null) ?? null,
      }));
    },

    /** Of `dids`, who has the subject with key `rkey` (of `kind`) as a favorite (favorites_by_rkey). */
    favoritedBy(dids: readonly string[], rkey: string, kind: FavoriteKind): Set<string> {
      if (dids.length === 0) return new Set();
      const rows = q(
        `SELECT DISTINCT did FROM favorites WHERE rkey = ? AND kind = ? AND did IN (${dids.map(() => "?").join(",")})`,
      ).all(rkey, kind, ...dids) as { did: string }[];
      return new Set(rows.map((r) => r.did));
    },

    /** How many favorites of each kind the account has. */
    favoriteCounts(did: string): Record<FavoriteKind, number> {
      const out: Record<FavoriteKind, number> = { show: 0, season: 0, episode: 0 };
      for (const r of q(`SELECT f.kind, COUNT(*) AS n FROM favorites f WHERE f.did = ? AND ${NOT_SUPERSEDED} GROUP BY f.kind`).all(did) as {
        kind: string;
        n: number;
      }[]) {
        if (r.kind === "show" || r.kind === "season" || r.kind === "episode") out[r.kind] = Number(r.n);
      }
      return out;
    },

    /** Whether the account has legacy season/episode favorites in at.stim.tv.favorite (not yet moved). */
    hasLegacyFavorites(did: string): boolean {
      return !!q("SELECT 1 FROM favorites WHERE did = ? AND collection = 'at.stim.tv.favorite' AND kind != 'show' LIMIT 1").get(did);
    },
  };
}
