/**
 * The home's Discover row's reads (src/lib/discoverServer.ts): one
 * viewer's own index (logs, lists, favorites), a stamp of it for the row's
 * cache, what the people they follow on tvlog logged and favorited (the
 * Activity row's network index plus public favorites), and the viewer's
 * dismissals (a per-account key/value row in account_migrations). No
 * schema of its own. Mixed into the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import type { Q, Tx } from "./storeRows.ts";

/** account_migrations name holding each account's Discover dismissals (see discoverDismissed). */
export const DISCOVER_DISMISSED = "discover.dismissed";
const DISCOVER_DISMISSED_MAX = 500;
/**
 * account_migrations name holding each account's season-scoped dismissals
 * (the wide season card's Dismiss): "<tmdbId>:<season>" keys, newest first.
 */
export const DISCOVER_DISMISSED_SEASONS = "discover.dismissedSeasons";

export function discoverStore(q: Q, tx: Tx) {
  function readDismissed(did: string): number[] {
    const r = q("SELECT detail FROM account_migrations WHERE did = ? AND name = ?").get(did, DISCOVER_DISMISSED) as
      | { detail: string | null }
      | undefined;
    if (!r?.detail) return [];
    try {
      const v = JSON.parse(r.detail) as unknown;
      return Array.isArray(v) ? v.filter((n): n is number => Number.isInteger(n) && n > 0) : [];
    } catch {
      return [];
    }
  }

  function readDismissedSeasons(did: string): string[] {
    const r = q("SELECT detail FROM account_migrations WHERE did = ? AND name = ?").get(did, DISCOVER_DISMISSED_SEASONS) as
      | { detail: string | null }
      | undefined;
    if (!r?.detail) return [];
    try {
      const v = JSON.parse(r.detail) as unknown;
      return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string" && /^[1-9]\d*:[1-9]\d*$/.test(k)) : [];
    } catch {
      return [];
    }
  }

  return {
    /**
     * What the Discover row needs from one viewer's own index, in one read:
     * the TV shows they logged, have on a watchlist, or on any other list
     * (shelves and custom lists); their `recentLimit` most recently watched
     * shows with the distinct episodes logged per season (diary plus the
     * listItem's watched episodes); and their favorite shows (manual order).
     * Index scans only (watches_by_show, list_items_by_show, favorites_by_kind).
     */
    discoverViewer(
      did: string,
      recentLimit: number,
    ): {
      logged: number[];
      watchlist: number[];
      listed: number[];
      recent: { tmdbId: number; lastMs: number; watched: Map<number, number> }[];
      favorites: { tmdbId: number; title: string | null }[];
    } {
      const ids = (rows: { tmdb_id: string | number }[]) =>
        rows.map((r) => Number(r.tmdb_id)).filter((n) => Number.isInteger(n) && n > 0);
      const logged = ids(
        q(`SELECT DISTINCT tmdb_id FROM watches WHERE did = ? AND media_type = 'tv' AND tmdb_id != ''`).all(did) as {
          tmdb_id: string;
        }[],
      );
      const items = q(
        `SELECT DISTINCT tmdb_id, list_type IN ('tv_show_watchlist', 'shared_watchlist') AS wl FROM list_items
           WHERE did = ? AND creative_work_type = 'tv_show' AND tmdb_id != ''`,
      ).all(did) as { tmdb_id: string; wl: number }[];
      const recentRows = q(
        `SELECT tmdb_id, MAX(watched_ms) AS last_ms FROM watches
           WHERE did = ? AND media_type = 'tv' AND tmdb_id != ''
           GROUP BY tmdb_id ORDER BY last_ms DESC, tmdb_id LIMIT ?`,
      ).all(did, recentLimit) as { tmdb_id: string; last_ms: number }[];
      const recentIds = JSON.stringify(recentRows.map((r) => r.tmdb_id));
      const perSeason = q(
        `SELECT tmdb_id, season, COUNT(*) AS n FROM (
           SELECT tmdb_id, season, episode FROM watches
             WHERE did = ?1 AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
               AND tmdb_id IN (SELECT value FROM json_each(?2))
           UNION
           SELECT li.tmdb_id, e.season, e.episode FROM list_items li
             JOIN list_item_episodes e ON e.did = li.did AND e.rkey = li.rkey
             WHERE li.did = ?1 AND li.tmdb_id IN (SELECT value FROM json_each(?2)))
         GROUP BY tmdb_id, season`,
      ).all(did, recentIds) as { tmdb_id: string; season: number; n: number }[];
      const watched = new Map<string, Map<number, number>>();
      for (const r of perSeason) {
        let m = watched.get(r.tmdb_id);
        if (!m) watched.set(r.tmdb_id, (m = new Map()));
        m.set(r.season, r.n);
      }
      // Shows only: the legacy-copy rule (favoritesStore NOT_SUPERSEDED)
      // concerns season and episode favorites.
      const favorites = (
        q(
          `SELECT f.tmdb_id, f.title FROM favorites f
             WHERE f.did = ? AND f.kind = 'show'
             ORDER BY f.position IS NULL, f.position, f.created_ms DESC LIMIT 30`,
        ).all(did) as { tmdb_id: number; title: string | null }[]
      ).map((r) => ({ tmdbId: Number(r.tmdb_id), title: r.title }));
      return {
        logged,
        watchlist: ids(items.filter((r) => r.wl)),
        listed: ids(items.filter((r) => !r.wl)),
        recent: recentRows
          .map((r) => ({ tmdbId: Number(r.tmdb_id), lastMs: r.last_ms, watched: watched.get(r.tmdb_id) ?? new Map() }))
          .filter((r) => Number.isInteger(r.tmdbId) && r.tmdbId > 0),
        favorites: favorites.filter((f) => Number.isInteger(f.tmdbId) && f.tmdbId > 0),
      };
    },

    /**
     * A cheap stamp of the viewer's own data the Discover row depends on
     * (logs, list items, favorites, dismissals): the row's cache is
     * recomputed when it changes, whichever client wrote. Counts and
     * maxima over index-only ranges.
     */
    discoverFingerprint(did: string): string {
      const r = q(
        `SELECT
           (SELECT COUNT(*) FROM watches WHERE did = ?1) AS w,
           (SELECT COALESCE(MAX(watched_ms), 0) FROM watches WHERE did = ?1) AS wm,
           (SELECT COUNT(*) FROM list_items WHERE did = ?1) AS l,
           (SELECT COALESCE(MAX(added_ms), 0) FROM list_items WHERE did = ?1) AS lm,
           (SELECT COUNT(*) FROM favorites WHERE did = ?1) AS f,
           (SELECT completed_at FROM account_migrations WHERE did = ?1 AND name = '${DISCOVER_DISMISSED}') AS d,
           (SELECT completed_at FROM account_migrations WHERE did = ?1 AND name = '${DISCOVER_DISMISSED_SEASONS}') AS ds`,
      ).get(did) as { w: number; wm: number; l: number; lm: number; f: number; d: number | null; ds: number | null };
      return `${r.w}.${r.wm}.${r.l}.${r.lm}.${r.f}.${r.d ?? 0}.${r.ds ?? 0}`;
    },

    /**
     * What the people `viewer` follows on tvlog (the Activity row's set,
     * `follows`) did with shows, from public data only:
     *
     *  - logs: each show and person with a public log (network_logs) since
     *    `sinceMs`, with that person's latest log time;
     *  - favorites: each show and person with a public favorite, of the
     *    show itself (`show`) or one of its seasons or episodes: the
     *    favorites index when the person's repo is indexed here (repo
     *    records only, never a space), plus the recent favorites on the
     *    network feed (network_events) for everyone else.
     *
     * Local SQL over primary-key ranges driven by the viewer's follows.
     */
    discoverFriendSignals(
      viewer: string,
      sinceMs: number,
      limit: number,
    ): {
      logs: { tmdbId: number; did: string; atMs: number }[];
      favorites: { tmdbId: number; did: string; show: boolean }[];
    } {
      const logs = (
        q(
          `SELECT l.tmdb_id, l.did, MAX(l.created_ms) AS at
             FROM follows f CROSS JOIN network_logs l ON l.did = f.did
             WHERE f.viewer = ?1 AND f.did != ?1 AND l.created_ms >= ?2
             GROUP BY l.tmdb_id, l.did ORDER BY at DESC LIMIT ?3`,
        ).all(viewer, sinceMs, limit) as { tmdb_id: number; did: string; at: number }[]
      ).map((r) => ({ tmdbId: Number(r.tmdb_id), did: r.did, atMs: r.at }));
      const favorites = (
        q(
          `SELECT tmdb_id, did, MAX(show) AS show FROM (
             SELECT fv.tmdb_id, fv.did, fv.kind = 'show' AS show
               FROM follows f CROSS JOIN favorites fv ON fv.did = f.did
               WHERE f.viewer = ?1 AND f.did != ?1
                 AND EXISTS (SELECT 1 FROM records r WHERE r.did = fv.did AND r.collection = fv.collection
                   AND r.rkey = fv.rkey AND r.source = 'repo')
             UNION ALL
             SELECT e.tmdb_id, e.did, e.season IS NULL AS show
               FROM follows f CROSS JOIN network_events e ON e.did = f.did
               WHERE f.viewer = ?1 AND f.did != ?1 AND e.kind = 'favorite')
           GROUP BY tmdb_id, did LIMIT ?2`,
        ).all(viewer, limit) as { tmdb_id: number; did: string; show: number }[]
      ).map((r) => ({ tmdbId: Number(r.tmdb_id), did: r.did, show: r.show === 1 }));
      const ok = (id: number) => Number.isInteger(id) && id > 0;
      return { logs: logs.filter((r) => ok(r.tmdbId)), favorites: favorites.filter((r) => ok(r.tmdbId)) };
    },

    /**
     * Shows the viewer hid from their Discover row (newest first). Kept as
     * one JSON list per account in account_migrations (name
     * DISCOVER_DISMISSED, detail = the ids, completed_at = last change):
     * an existing per-account key/value row, so no schema step. Local to
     * this server, never in a record.
     */
    discoverDismissed(did: string): number[] {
      return readDismissed(did);
    },

    /** The viewer's season-scoped dismissals, "<tmdbId>:<season>", newest first. Same kind of row as discoverDismissed. */
    discoverDismissedSeasons(did: string): string[] {
      return readDismissedSeasons(did);
    },

    /** Hides one season of a show from the viewer's Discover row (at most DISCOVER_DISMISSED_MAX kept). */
    dismissDiscoverSeason(did: string, tmdbId: number, season: number, now: number): void {
      const key = `${tmdbId}:${season}`;
      tx(() => {
        const keys = readDismissedSeasons(did).filter((k) => k !== key);
        keys.unshift(key);
        q(
          `INSERT INTO account_migrations (did, name, completed_at, detail) VALUES (?, ?, ?, ?)
           ON CONFLICT (did, name) DO UPDATE SET completed_at = excluded.completed_at, detail = excluded.detail`,
        ).run(did, DISCOVER_DISMISSED_SEASONS, now, JSON.stringify(keys.slice(0, DISCOVER_DISMISSED_MAX)));
      });
    },

    /** Hides a show from the viewer's Discover row for good (at most DISCOVER_DISMISSED_MAX kept). */
    dismissDiscover(did: string, tmdbId: number, now: number): void {
      tx(() => {
        const ids = readDismissed(did).filter((n) => n !== tmdbId);
        ids.unshift(tmdbId);
        q(
          `INSERT INTO account_migrations (did, name, completed_at, detail) VALUES (?, ?, ?, ?)
           ON CONFLICT (did, name) DO UPDATE SET completed_at = excluded.completed_at, detail = excluded.detail`,
        ).run(did, DISCOVER_DISMISSED, now, JSON.stringify(ids.slice(0, DISCOVER_DISMISSED_MAX)));
      });
    },
  };
}
