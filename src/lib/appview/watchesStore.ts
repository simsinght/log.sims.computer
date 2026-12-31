/**
 * Reads of the diary index (watches, joined to the raw records where a
 * reader wants the record values): diary pages, show/season/episode
 * aggregates, /history's orderings and search facts, the home's inputs.
 * Rows are written only by record indexing (./recordsStore.ts). Mixed into
 * the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { WATCH, type WatchRow } from "./derive.ts";
import { byRkeyDesc, precisionOf, toRaw, type Q, type RawRecord, type Row } from "./storeRows.ts";
import { SAME_DAY_AFTER_MS, SAME_DAY_BEFORE_MS } from "../sources/popfeedNotes.ts";

/**
 * The diary as History reads it when the account has Popfeed records here
 * (./popfeedStore.ts): three arms with the same columns as `watches`, plus
 *  - pf_json: the row read as an at.stim.tv.log-shaped value (NULL on
 *    tvlog's own rows, whose value is their stored record);
 *  - lvl: 'e' an episode, 's' a season, 'w' a whole show (NULL: a tvlog log
 *    that names no episode, which History never listed);
 *  - stat: 1 when the row may count and time in stats (tvlog's episode
 *    logs, dated Popfeed episode logs), 0 for what is only evidence of
 *    watching (season/show logs, reviews, notes): never counted, never in a
 *    pace, binge or "as it aired".
 * Arms:
 *  1. tvlog's own watches;
 *  2. dated Popfeed logs at every level (day precision); an episode log is
 *     left out when tvlog has a log of that episode on that calendar day in
 *     some timezone (noon - 26 h .. noon + 24 h);
 *  3. Popfeed reviews (with or without text) and notes, as "watched it",
 *     one per subject (the earliest), left out when a log of the author's
 *     already covers it (its linked log; any tvlog or Popfeed log of that
 *     episode, of that season, of that show). Dated by
 *     ../sources/popfeedNotes.ts historyDate (createdAt's day, however
 *     late; undated without one).
 * The outer `did = ?` is pushed into each arm, so each reads its own index.
 */
export const HISTORY_WATCHES = `(
  SELECT did, rkey, tmdb_id, media_type, season, episode, watched_at, watched_ms, rewatch, tags, note, has_note,
    subject_uri, created_at, watched_precision, NULL AS pf_json,
    CASE WHEN season IS NOT NULL AND episode IS NOT NULL THEN 'e' END AS lvl, 1 AS stat FROM watches
  UNION ALL
  SELECT p.did, p.rkey, p.tmdb_id, 'tv', p.season, p.episode, p.watched_at, p.day_ms, p.revisit, '[]', NULL, 0,
    NULL, NULL, 'day', p.json,
    CASE WHEN p.episode IS NOT NULL THEN 'e' WHEN p.season IS NOT NULL THEN 's' ELSE 'w' END,
    CASE WHEN p.episode IS NOT NULL THEN 1 ELSE 0 END FROM pf_logs p
   WHERE (p.season IS NOT NULL OR p.episode IS NULL)
     AND (p.episode IS NULL OR NOT EXISTS (SELECT 1 FROM watches o WHERE o.did = p.did AND o.tmdb_id = p.tmdb_id AND o.season = p.season
       AND o.episode = p.episode AND o.watched_ms BETWEEN p.day_ms - ${SAME_DAY_BEFORE_MS} AND p.day_ms + ${SAME_DAY_AFTER_MS}))
  UNION ALL
  SELECT r.did, r.rkey, r.tmdb_id, 'tv', r.season, r.episode, r.w_at, r.w_ms, 0, '[]', NULL, 0, NULL, NULL, r.w_prec,
    json_object('$type', r.collection, 'tmdbId', r.tmdb_id, 'mediaType', 'tv', 'season', r.season, 'episode', r.episode,
      'watchedAt', NULLIF(r.w_at, ''), 'watchedAtPrecision', r.w_prec),
    CASE WHEN r.episode IS NOT NULL THEN 'e' WHEN r.season IS NOT NULL THEN 's' ELSE 'w' END, 0
  FROM (
    SELECT n.did, n.rkey, n.collection, CAST(n.tmdb_id AS TEXT) AS tmdb_id, n.season, n.episode, n.w_at, n.w_ms, n.w_prec
    FROM pf_notes n
    WHERE (n.episode IS NULL OR n.season IS NOT NULL)
      AND NOT (n.log_rkey IS NOT NULL AND EXISTS (SELECT 1 FROM pf_logs l WHERE l.did = n.did AND l.rkey = n.log_rkey))
      AND NOT EXISTS (SELECT 1 FROM pf_notes m WHERE m.did = n.did AND m.tmdb_id = n.tmdb_id AND m.season IS n.season
        AND m.episode IS n.episode AND (m.created_ms < n.created_ms OR (m.created_ms = n.created_ms AND m.collection || m.rkey < n.collection || n.rkey)))
      AND NOT EXISTS (SELECT 1 FROM watches o WHERE o.did = n.did AND o.tmdb_id = CAST(n.tmdb_id AS TEXT)
        AND (n.season IS NULL OR o.season = n.season) AND (n.episode IS NULL OR o.episode = n.episode))
      AND NOT EXISTS (SELECT 1 FROM pf_logs o WHERE o.did = n.did AND o.tmdb_id = CAST(n.tmdb_id AS TEXT)
        AND (n.season IS NULL OR o.season = n.season) AND (n.episode IS NULL OR o.episode = n.episode))
  ) r
)`;

// History's readers pass `sources` (readers.ts historyStore) to read HISTORY_WATCHES.
const from = (sources?: boolean) => (sources ? HISTORY_WATCHES : "watches");

export interface ShowSummary {
  tmdbId: string;
  mediaType: string;
  plays: number;
  distinctEpisodes: number;
  firstWatchedMs: number | null;
  lastWatchedMs: number | null;
}

export interface ShowAggregate {
  tmdbId: string;
  plays: number;
  distinctEpisodes: number;
  firstWatchedMs: number | null;
  lastWatchedMs: number | null;
  seasons: {
    season: number;
    plays: number;
    distinctEpisodes: number;
    firstWatchedMs: number | null;
    lastWatchedMs: number | null;
  }[];
}

export function watchesStore(q: Q) {
  return {
    // --- diary rows -----------------------------------------------------------

    /**
     * One page of the diary in true watched order (newest first), keyset-
     * paginated on (watched_ms, rkey) so a page boundary never skips or
     * repeats a row. Pass the returned cursor back for the next page.
     */
    watchesPage(did: string, opts: { limit: number; cursor?: string | null }): {
      watches: WatchRow[];
      cursor: string | null;
    } {
      const limit = Math.min(Math.max(Math.trunc(opts.limit) || 1, 1), 500);
      const c = decodeCursor(opts.cursor);
      const rows = (
        c
          ? q(
              `SELECT * FROM watches WHERE did = ? AND (watched_ms, rkey) < (?, ?)
               ORDER BY watched_ms DESC, rkey DESC LIMIT ?`,
            ).all(did, c.ms, c.rkey, limit + 1)
          : q(
              `SELECT * FROM watches WHERE did = ?
               ORDER BY watched_ms DESC, rkey DESC LIMIT ?`,
            ).all(did, limit + 1)
      );
      const page = rows.slice(0, limit).map(toWatch);
      const last = page[page.length - 1];
      return {
        watches: page,
        cursor: rows.length > limit && last ? `${last.watchedMs}:${last.rkey}` : null,
      };
    },

    /** All of one show's watches, in episode order then watched order. */
    showWatches(did: string, tmdbId: number | string): WatchRow[] {
      return (
        q(
          `SELECT * FROM watches WHERE did = ? AND tmdb_id = ?
           ORDER BY season, episode, watched_ms, rkey`,
        ).all(did, String(tmdbId))
      ).map(toWatch);
    },

    /** Per-show totals and per-season first/last watch for one show. */
    showAggregate(did: string, tmdbId: number | string): ShowAggregate | null {
      const id = String(tmdbId);
      const total = q(
        `SELECT COUNT(*) AS plays,
           COUNT(DISTINCT CASE WHEN season IS NOT NULL AND episode IS NOT NULL
             THEN season || '-' || episode END) AS episodes,
           MIN(NULLIF(watched_ms, 0)) AS first_ms, MAX(watched_ms) AS last_ms
         FROM watches WHERE did = ? AND tmdb_id = ?`,
      ).get(did, id) as { plays: number; episodes: number; first_ms: number | null; last_ms: number | null };
      if (!total.plays) return null;
      const seasons = q(
        `SELECT season, COUNT(*) AS plays, COUNT(DISTINCT episode) AS episodes,
           MIN(NULLIF(watched_ms, 0)) AS first_ms, MAX(watched_ms) AS last_ms
         FROM watches WHERE did = ? AND tmdb_id = ? AND season IS NOT NULL AND episode IS NOT NULL
         GROUP BY season ORDER BY season`,
      ).all(did, id) as { season: number; plays: number; episodes: number; first_ms: number | null; last_ms: number | null }[];
      return {
        tmdbId: id,
        plays: total.plays,
        distinctEpisodes: total.episodes,
        firstWatchedMs: total.first_ms,
        lastWatchedMs: total.last_ms || null,
        seasons: seasons.map((s) => ({
          season: s.season,
          plays: s.plays,
          distinctEpisodes: s.episodes,
          firstWatchedMs: s.first_ms,
          lastWatchedMs: s.last_ms || null,
        })),
      };
    },

    /** Every show the account has watched, most recently watched first. */
    showsByLastWatched(did: string, opts: { limit: number; offset?: number }): ShowSummary[] {
      return (
        q(
          `SELECT tmdb_id, media_type, COUNT(*) AS plays,
             COUNT(DISTINCT CASE WHEN season IS NOT NULL AND episode IS NOT NULL
               THEN season || '-' || episode END) AS episodes,
             MIN(NULLIF(watched_ms, 0)) AS first_ms, MAX(watched_ms) AS last_ms
           FROM watches WHERE did = ? AND tmdb_id != ''
           GROUP BY tmdb_id, media_type
           ORDER BY last_ms DESC, tmdb_id LIMIT ? OFFSET ?`,
        ).all(did, opts.limit, opts.offset ?? 0) as {
          tmdb_id: string;
          media_type: string;
          plays: number;
          episodes: number;
          first_ms: number | null;
          last_ms: number;
        }[]
      ).map((r) => ({
        tmdbId: r.tmdb_id,
        mediaType: r.media_type,
        plays: r.plays,
        distinctEpisodes: r.episodes,
        firstWatchedMs: r.first_ms,
        lastWatchedMs: r.last_ms || null,
      }));
    },

    /** Notes for a show, optionally narrowed to a season or one episode. */
    notes(
      did: string,
      tmdbId: number | string,
      at?: { season?: number; episode?: number },
    ): WatchRow[] {
      const args: (string | number)[] = [did, String(tmdbId)];
      let where = "did = ? AND tmdb_id = ? AND has_note = 1";
      if (at?.season !== undefined) {
        where += " AND season = ?";
        args.push(at.season);
        if (at.episode !== undefined) {
          where += " AND episode = ?";
          args.push(at.episode);
        }
      }
      return (
        q(`SELECT * FROM watches WHERE ${where} ORDER BY season, episode, watched_ms, rkey`).all(
          ...args,
        )
      ).map(toWatch);
    },

    /** Whether the index holds `did`'s diary log `rkey` (a friends note is shown only while its log exists). */
    hasWatch(did: string, rkey: string): boolean {
      return q("SELECT 1 FROM watches WHERE did = ? AND rkey = ? LIMIT 1").get(did, rkey) !== undefined;
    },

    /** The rkeys the in-memory watch index would hold (TV episode watches). */
    tvEpisodeWatchRkeys(did: string): string[] {
      return (
        q(
          `SELECT rkey FROM watches WHERE did = ? AND media_type = 'tv'
             AND season IS NOT NULL AND episode IS NOT NULL AND tmdb_id != ''
           ORDER BY rkey`,
        ).all(did) as { rkey: string }[]
      ).map((r) => r.rkey);
    },

    // --- the home ----------------------------------------------------------------

    /**
     * For the home's empty Next up line: whether the account has any TV log,
     * and any TV show on its watchlist (the TV Watchlist shelf, or its own
     * entries in a shared one). Index-only lookups, LIMIT 1 each.
     */
    homeFlags(did: string): { hasLogs: boolean; hasWatchlist: boolean } {
      const hasLogs = !!q(
        `SELECT 1 FROM watches WHERE did = ? AND media_type = 'tv' AND tmdb_id != '' LIMIT 1`,
      ).get(did);
      const hasWatchlist = !!q(
        `SELECT 1 FROM list_items
           WHERE did = ? AND list_type IN ('tv_show_watchlist', 'shared_watchlist')
             AND creative_work_type = 'tv_show' LIMIT 1`,
      ).get(did);
      return { hasLogs, hasWatchlist };
    },

    /**
     * Every TV show the account has logged (any watch, dated or not) or has
     * on any list, as tmdbIds — what the home's Discover row leaves out. Two
     * index-only scans (watches_by_show, list_items_by_show).
     */
    knownTvIds(did: string): string[] {
      return (
        q(
          `SELECT DISTINCT tmdb_id FROM watches
             WHERE did = ? AND media_type = 'tv' AND tmdb_id != ''
           UNION
           SELECT DISTINCT tmdb_id FROM list_items
             WHERE did = ? AND creative_work_type = 'tv_show' AND tmdb_id != ''`,
        ).all(did, did) as { tmdb_id: string }[]
      ).map((r) => r.tmdb_id);
    },

    /**
     * The home Watching grid's ranking input: each TV show's newest DATED
     * watch at or after `sinceMs`, newest first, ties by id. Undated watches
     * (watched_ms 0) never qualify, nor do coarse ones (a record whose
     * watched_precision is "month" or "year"; an unknown value is NULL there,
     * i.e. exact, as watchDate.ts reads it). A range scan of watches_by_time over the window, so
     * the cost follows recent activity, not the size of the history.
     *
     * `sources` (./withSources.ts withPopfeedNextUp, only for an account
     * with Popfeed episode logs here): the account's dated Popfeed episode
     * logs count too (day precision: the day's noon UTC, pf_logs.day_ms), a
     * second range scan of pf_logs_by_time in the same query. Without it the
     * query is the one it always was.
     */
    lastDatedTvWatchesSince(did: string, sinceMs: number, sources = false): { tmdbId: string; lastMs: number }[] {
      if (sources) {
        const since = Math.max(1, sinceMs);
        return (
          q(
            `SELECT tmdb_id, MAX(last_ms) AS last_ms FROM (
               SELECT w.tmdb_id AS tmdb_id, MAX(w.watched_ms) AS last_ms
               FROM watches w
               WHERE w.did = ? AND w.watched_ms >= ? AND w.media_type = 'tv' AND w.tmdb_id != ''
                 AND COALESCE(w.watched_precision, '') NOT IN ('month', 'year')
               GROUP BY w.tmdb_id
               UNION ALL
               SELECT p.tmdb_id AS tmdb_id, MAX(p.day_ms) AS last_ms
               FROM pf_logs p
               WHERE p.did = ? AND p.day_ms >= ? AND p.season IS NOT NULL AND p.episode IS NOT NULL AND p.tmdb_id != ''
               GROUP BY p.tmdb_id
             )
             GROUP BY tmdb_id
             ORDER BY last_ms DESC, tmdb_id`,
          ).all(did, since, did, since) as { tmdb_id: string; last_ms: number }[]
        ).map((r) => ({ tmdbId: r.tmdb_id, lastMs: r.last_ms }));
      }
      return (
        q(
          `SELECT w.tmdb_id, MAX(w.watched_ms) AS last_ms
           FROM watches w
           WHERE w.did = ? AND w.watched_ms >= ? AND w.media_type = 'tv' AND w.tmdb_id != ''
             AND COALESCE(w.watched_precision, '') NOT IN ('month', 'year')
           GROUP BY w.tmdb_id
           ORDER BY last_ms DESC, w.tmdb_id`,
        ).all(did, Math.max(1, sinceMs)) as { tmdb_id: string; last_ms: number }[]
      ).map((r) => ({ tmdbId: r.tmdb_id, lastMs: r.last_ms }));
    },

    // --- reader queries (src/lib/appview/readers.ts) -----------------------
    // Each returns the RAW record values where a page's existing transform
    // (records.ts, watchIndex.ts) should run over them unchanged, so the
    // index path and the PDS path produce the same objects.

    /**
     * One page of TV diary records in true watched order (newest first), as
     * raw values: watchesPage's keyset over (watched_ms, rkey), joined to the
     * stored JSON. Records of any other mediaType (movie logs an earlier
     * import wrote) stay in the index but are never on a page
     * (src/lib/mediaType.ts), so a page is full of rows the reader shows.
     */
    watchRecordsPage(did: string, opts: { limit: number; cursor?: string | null; sources?: boolean }): {
      records: RawRecord[];
      cursor: string | null;
    } {
      const limit = Math.min(Math.max(Math.trunc(opts.limit) || 1, 1), 500);
      const c = decodeCursor(opts.cursor);
      // With sources, a Popfeed row has no stored record: its value is pf_json, cid "".
      // The Episodes list takes Popfeed's episode-level rows only.
      const episodesOnly = opts.sources ? " AND (w.pf_json IS NULL OR w.lvl = 'e')" : "";
      const cols = opts.sources
        ? `w.rkey AS rkey, w.watched_ms AS watched_ms, COALESCE(r.cid, '') AS cid, COALESCE(r.json, w.pf_json) AS json
        FROM ${HISTORY_WATCHES} w LEFT JOIN records r
          ON w.pf_json IS NULL AND r.did = w.did AND r.collection = '${WATCH}' AND r.rkey = w.rkey`
        : `w.rkey AS rkey, w.watched_ms AS watched_ms, r.cid AS cid, r.json AS json
        FROM watches w JOIN records r
          ON r.did = w.did AND r.collection = '${WATCH}' AND r.rkey = w.rkey`;
      const rows = (
        c
          ? q(
              `SELECT ${cols} WHERE w.did = ? AND w.media_type = 'tv'${episodesOnly} AND (w.watched_ms, w.rkey) < (?, ?)
               ORDER BY w.watched_ms DESC, w.rkey DESC LIMIT ?`,
            ).all(did, c.ms, c.rkey, limit + 1)
          : q(
              `SELECT ${cols} WHERE w.did = ? AND w.media_type = 'tv'${episodesOnly}
               ORDER BY w.watched_ms DESC, w.rkey DESC LIMIT ?`,
            ).all(did, limit + 1)
      ) as { rkey: string; watched_ms: number; cid: string; json: string | null }[];
      const page = rows.slice(0, limit).filter((r): r is { rkey: string; watched_ms: number; cid: string; json: string } => r.json !== null);
      const last = page[page.length - 1];
      return {
        records: page.map(toRaw),
        cursor: rows.length > limit && last ? `${last.watched_ms}:${last.rkey}` : null,
      };
    },

    /**
     * The newest `limit` diary records by rkey, as raw values: exactly the
     * window one listRecords page (newest rkey first) returns.
     */
    watchRecordsByRkey(did: string, limit: number): RawRecord[] {
      return (
        q(
          `SELECT rkey, cid, json FROM records WHERE did = ? AND collection = '${WATCH}'
           ORDER BY rkey DESC LIMIT ?`,
        ).all(did, limit)
      ).map(toRaw);
    },

    /** One show's diary records (any media type with that tmdbId), newest rkey first. */
    watchRecordsForShow(did: string, tmdbId: number | string): RawRecord[] {
      return (
        q(
          `SELECT w.rkey AS rkey, r.cid AS cid, r.json AS json
           FROM watches w CROSS JOIN records r
             ON r.did = w.did AND r.collection = '${WATCH}' AND r.rkey = w.rkey
           WHERE w.did = ? AND w.tmdb_id = ?`,
        ).all(did, String(tmdbId)) as { rkey: string; cid: string; json: string }[]
      )
        .sort(byRkeyDesc)
        .map(toRaw);
    },

    // --- /history, show pages ------------------------------------------------

    /**
     * When each episode of a show was first watched, keyed "<season>-<episode>"
     * (watchIndex.firstWatchedAt's key, rule and shape): an undated watch
     * (watched_ms 0) is earlier than any dated one, so such an episode maps
     * to watchedAt "" (first watched, date unknown); a coarse first watch
     * carries its precision.
     */
    firstWatchPerEpisode(
      did: string,
      tmdbId: number | string,
    ): Record<string, { watchedAt: string; watchedAtPrecision?: "year" | "month" | "day" }> {
      // SQLite: the bare watched_at / watched_precision come from the
      // MIN(watched_ms) row.
      const rows = q(
        `SELECT season, episode, MIN(watched_ms) AS first_ms, watched_at, watched_precision,
           SUM(watched_ms = 0) AS undated
         FROM watches
         WHERE did = ? AND tmdb_id = ? AND season IS NOT NULL AND episode IS NOT NULL
         GROUP BY season, episode ORDER BY season, episode`,
      ).all(did, String(tmdbId)) as {
        season: number;
        episode: number;
        watched_at: string;
        watched_precision: string | null;
        undated: number;
      }[];
      const out: Record<string, { watchedAt: string; watchedAtPrecision?: "year" | "month" | "day" }> = {};
      for (const r of rows) {
        const p = precisionOf(r.watched_precision);
        out[`${r.season}-${r.episode}`] =
          r.undated > 0
            ? { watchedAt: "" }
            : { watchedAt: r.watched_at, ...(p ? { watchedAtPrecision: p } : {}) };
      }
      return out;
    },

    /**
     * The /history Shows view's ordering, as a keyset page: every show with a
     * TV episode watch (positive numeric tmdbId), by its newest dated watch
     * (undated shows last), ties by numeric id. `after` is the last show of
     * the previous page. Returns up to `limit` rows.
     */
    showsByLastEpisodeWatch(
      did: string,
      opts: { limit: number; after?: { lastMs: number | null; tmdbId: number } | null; sources?: boolean },
    ): {
      tmdbId: number;
      lastMs: number | null;
      lastAt: string;
      lastPrecision: WatchRow["watchedAtPrecision"];
    }[] {
      const base = `SELECT tmdb_id, MAX(NULLIF(watched_ms, 0)) AS last_ms, watched_at AS last_at,
          watched_precision AS last_precision
        FROM ${from(opts.sources)}
        WHERE did = ? AND media_type = 'tv' AND ${opts.sources ? "lvl IS NOT NULL" : "season IS NOT NULL AND episode IS NOT NULL"}
          AND tmdb_id GLOB '[1-9]*' AND tmdb_id NOT GLOB '*[^0-9]*'
        GROUP BY tmdb_id`;
      const order = "ORDER BY last_ms IS NULL, last_ms DESC, CAST(tmdb_id AS INTEGER) LIMIT ?";
      const a = opts.after;
      const rows = (
        !a
          ? q(`${base} ${order}`).all(did, opts.limit)
          : a.lastMs === null
            ? q(`${base} HAVING last_ms IS NULL AND CAST(tmdb_id AS INTEGER) > ? ${order}`).all(
                did,
                a.tmdbId,
                opts.limit,
              )
            : q(
                `${base} HAVING last_ms IS NULL OR last_ms < ?
                   OR (last_ms = ? AND CAST(tmdb_id AS INTEGER) > ?) ${order}`,
              ).all(did, a.lastMs, a.lastMs, a.tmdbId, opts.limit)
      ) as { tmdb_id: string; last_ms: number | null; last_at: string; last_precision: string | null }[];
      return rows.map((r) => ({
        tmdbId: Number(r.tmdb_id),
        lastMs: r.last_ms ?? null,
        lastAt: r.last_ms === null || r.last_ms === undefined ? "" : r.last_at,
        lastPrecision: r.last_ms === null || r.last_ms === undefined ? null : precisionOf(r.last_precision),
      }));
    },

    /**
     * /history Seasons: one row per (show, season) with TV episode watches,
     * newest watch first (undated last), ties by show id then season; keyset
     * paged on (last_ms, tmdb_id, season).
     */
    seasonsByLastEpisodeWatch(
      did: string,
      opts: {
        limit: number;
        after?: { lastMs: number | null; tmdbId: number; season: number } | null;
        sources?: boolean;
      },
    ): {
      tmdbId: number;
      season: number;
      lastMs: number | null;
      lastAt: string;
      lastPrecision: WatchRow["watchedAtPrecision"];
    }[] {
      const base = `SELECT tmdb_id, season, MAX(NULLIF(watched_ms, 0)) AS last_ms, watched_at AS last_at,
          watched_precision AS last_precision
        FROM ${from(opts.sources)}
        WHERE did = ? AND media_type = 'tv' AND ${opts.sources ? "lvl IN ('e', 's')" : "season IS NOT NULL AND episode IS NOT NULL"}
          AND season >= 0
          AND tmdb_id GLOB '[1-9]*' AND tmdb_id NOT GLOB '*[^0-9]*'
        GROUP BY tmdb_id, season`;
      const order =
        "ORDER BY last_ms IS NULL, last_ms DESC, CAST(tmdb_id AS INTEGER), season LIMIT ?";
      const later = "(CAST(tmdb_id AS INTEGER) > ? OR (CAST(tmdb_id AS INTEGER) = ? AND season > ?))";
      const a = opts.after;
      const rows = (
        !a
          ? q(`${base} ${order}`).all(did, opts.limit)
          : a.lastMs === null
            ? q(`${base} HAVING last_ms IS NULL AND ${later} ${order}`).all(
                did,
                a.tmdbId,
                a.tmdbId,
                a.season,
                opts.limit,
              )
            : q(
                `${base} HAVING last_ms IS NULL OR last_ms < ?
                   OR (last_ms = ? AND ${later}) ${order}`,
              ).all(did, a.lastMs, a.lastMs, a.tmdbId, a.tmdbId, a.season, opts.limit)
      ) as {
        tmdb_id: string;
        season: number;
        last_ms: number | null;
        last_at: string;
        last_precision: string | null;
      }[];
      return rows.map((r) => ({
        tmdbId: Number(r.tmdb_id),
        season: r.season,
        lastMs: r.last_ms ?? null,
        lastAt: r.last_ms === null || r.last_ms === undefined ? "" : r.last_at,
        lastPrecision: r.last_ms === null || r.last_ms === undefined ? null : precisionOf(r.last_precision),
      }));
    },

    /**
     * Each watched episode's first watch for a set of shows (TV episode
     * watches only), one row per (show, season, episode); firstMs null when
     * that first watch has no time — an undated watch (watched_ms 0) counts
     * as earlier than any dated one (showStats' firstWatches rule).
     * firstPrecision is that first watch's watchedAtPrecision (null = exact).
     */
    firstEpisodeWatches(
      did: string,
      tmdbIds: (number | string)[],
      sources?: boolean,
    ): {
      tmdbId: string;
      season: number;
      episode: number;
      firstMs: number | null;
      firstPrecision: WatchRow["watchedAtPrecision"];
    }[] {
      if (tmdbIds.length === 0) return [];
      return (
        q(
          // SQLite: the bare watched_precision comes from the MIN(watched_ms) row.
          `SELECT tmdb_id, season, episode,
             CASE WHEN SUM(watched_ms = 0) > 0 THEN NULL ELSE MIN(watched_ms) END AS first_ms,
             watched_precision
           FROM ${from(sources)}
           WHERE did = ? AND tmdb_id IN (SELECT value FROM json_each(?))
             AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL${sources ? " AND stat = 1" : ""}
           GROUP BY tmdb_id, season, episode`,
        ).all(did, JSON.stringify(tmdbIds.map(String))) as {
          tmdb_id: string;
          season: number;
          episode: number;
          first_ms: number | null;
          watched_precision: string | null;
        }[]
      ).map((r) => ({
        tmdbId: r.tmdb_id,
        season: r.season,
        episode: r.episode,
        firstMs: r.first_ms ?? null,
        firstPrecision: r.first_ms === null || r.first_ms === undefined ? null : precisionOf(r.watched_precision),
      }));
    },

    /** Whether `did`'s merged History has an Episodes row from Popfeed. */
    popfeedHistoryHasEpisodes(did: string): boolean {
      return q(`SELECT 1 FROM ${HISTORY_WATCHES} WHERE did = ? AND pf_json IS NOT NULL AND lvl = 'e' LIMIT 1`).get(did) !== undefined;
    },

    /**
     * `did`'s Popfeed history rows (logs, reviews, notes: HISTORY_WATCHES'
     * Popfeed arms), newest first, undated last, at most `limit`: a
     * profile's Recently watched (episode and season rows as season cards,
     * show rows as show cards).
     */
    popfeedHistoryRecent(did: string, limit: number): {
      tmdbId: number;
      season: number | null;
      lvl: "e" | "s" | "w";
      watchedAt: string;
      watchedAtPrecision: WatchRow["watchedAtPrecision"];
    }[] {
      return (
        q(
          `SELECT tmdb_id, season, lvl, watched_at, watched_ms, watched_precision FROM ${HISTORY_WATCHES}
           WHERE did = ? AND pf_json IS NOT NULL AND lvl IS NOT NULL
           ORDER BY watched_ms = 0, watched_ms DESC, rkey DESC LIMIT ?`,
        ).all(did, limit) as { tmdb_id: string; season: number | null; lvl: "e" | "s" | "w"; watched_at: string; watched_ms: number; watched_precision: string | null }[]
      ).map((r) => ({
        tmdbId: Number(r.tmdb_id),
        season: r.season ?? null,
        lvl: r.lvl,
        watchedAt: r.watched_ms === 0 ? "" : r.watched_at,
        watchedAtPrecision: r.watched_ms === 0 ? null : precisionOf(r.watched_precision),
      }));
    },

    /**
     * TV episode watches in true watched order (newest first), lightweight
     * columns only, read lazily: the caller stops when it has enough.
     */
    *episodeWatchesByTime(did: string, sources?: boolean): Generator<{
      tmdbId: string;
      season: number;
      episode: number;
      watchedAt: string;
      watchedAtPrecision: WatchRow["watchedAtPrecision"];
    }> {
      const it = q(
        `SELECT tmdb_id, season, episode, watched_at, watched_precision FROM ${from(sources)}
         WHERE did = ? AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
         ORDER BY watched_ms DESC, rkey DESC`,
      ).iterate(did) as Iterable<{
        tmdb_id: string;
        season: number;
        episode: number;
        watched_at: string;
        watched_precision: string | null;
      }>;
      for (const r of it) {
        yield {
          tmdbId: r.tmdb_id,
          season: r.season,
          episode: r.episode,
          watchedAt: r.watched_at,
          watchedAtPrecision: precisionOf(r.watched_precision),
        };
      }
    },

    /**
     * Every TV episode watch of the account (rewatches too), light columns
     * plus note and tags, in /history's Episodes order (newest first, undated
     * last). What /history's search and filters match over
     * (src/lib/historySearch.ts); ~5,000 rows for the largest account.
     */
    episodeWatchFacts(did: string, sources?: boolean): {
      rkey: string;
      tmdbId: string;
      season: number;
      episode: number;
      watchedAt: string;
      watchedAtPrecision: WatchRow["watchedAtPrecision"];
      note: string | null;
      tags: string[];
    }[] {
      return (
        q(
          `SELECT rkey, tmdb_id, season, episode, watched_at, watched_ms, watched_precision, note, tags
           FROM ${from(sources)}
           WHERE did = ? AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL${sources ? " AND stat = 1" : ""}
           ORDER BY watched_ms DESC, rkey DESC`,
        ).all(did) as {
          rkey: string;
          tmdb_id: string;
          season: number;
          episode: number;
          watched_at: string;
          watched_ms: number;
          watched_precision: string | null;
          note: string | null;
          tags: string;
        }[]
      ).map((r) => ({
        rkey: r.rkey,
        tmdbId: r.tmdb_id,
        season: r.season,
        episode: r.episode,
        watchedAt: r.watched_ms === 0 ? "" : r.watched_at,
        watchedAtPrecision: r.watched_ms === 0 ? null : precisionOf(r.watched_precision),
        note: r.note,
        // Most logs have no tags: skip the parse for those.
        tags: r.tags && r.tags !== "[]" ? (JSON.parse(r.tags) as string[]) : [],
      }));
    },
  };
}

function decodeCursor(c: string | null | undefined): { ms: number; rkey: string } | null {
  if (!c) return null;
  const i = c.indexOf(":");
  if (i <= 0) return null;
  const ms = Number(c.slice(0, i));
  const rkey = c.slice(i + 1);
  return Number.isFinite(ms) && rkey ? { ms, rkey } : null;
}

function toWatch(r: Row): WatchRow {
  return {
    rkey: r.rkey as string,
    tmdbId: r.tmdb_id as string,
    mediaType: r.media_type as string,
    season: (r.season as number | null) ?? null,
    episode: (r.episode as number | null) ?? null,
    watchedAt: r.watched_at as string,
    watchedMs: r.watched_ms as number,
    watchedAtPrecision: precisionOf(r.watched_precision),
    rewatch: r.rewatch === 1,
    tags: JSON.parse((r.tags as string) || "[]") as string[],
    note: (r.note as string | null) ?? null,
    subjectUri: (r.subject_uri as string | null) ?? null,
    createdAt: (r.created_at as string | null) ?? null,
  };
}
