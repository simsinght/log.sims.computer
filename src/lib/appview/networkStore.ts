/**
 * The Activity row's network index (schema v5, v11, v12; src/lib/friends):
 * public at.stim.tv.log records of ANY account (network_logs: lean rows and
 * the public note, no tags, no raw JSON), followed accounts' recent
 * favorites and Watchlist adds (network_events: identifiers and dates
 * only), accounts seen with tvlog records and their one-time catch-up
 * (network_accounts), and each viewer's tvlog follow set (follows). Kept
 * apart from records/watches, which hold signed-in accounts' full diaries.
 * Mixed into the Store by ./store.ts.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import type { FriendLog, NetworkEvent, NetworkLog } from "../friends/feed.ts";
import { countOf, didsOf, type Q, type Tx } from "./storeRows.ts";

/**
 * Accounts whose public logs the network index keeps (`col` names the DID
 * column): those some viewer here follows on tvlog (the `follows` table, the
 * Activity row's set). Suggestions ("people you know") show no activity, so
 * they add nothing here.
 */
const TRACKED = (col: string) => `EXISTS (SELECT 1 FROM follows f WHERE f.did = ${col})`;

export function networkStore(q: Q, tx: Tx) {
  // The retention statements (pruneNetwork), one function each.
  function pruneSteps(minCreatedMs: number, cap: number): (() => number)[] {
    return [
      () => Number(q("DELETE FROM network_logs WHERE created_ms < ?").run(minCreatedMs).changes),
      () => Number(q(`DELETE FROM network_logs WHERE NOT ${TRACKED("network_logs.did")}`).run().changes),
      () => {
        q(
          `UPDATE network_accounts SET catchup_state = 'idle', catchup_attempts = 0
           WHERE catchup_state != 'idle'
             AND NOT ${TRACKED("network_accounts.did")}`,
        ).run();
        return 0;
      },
      () =>
        Number(
          q(
            `DELETE FROM network_logs WHERE (did, rkey) IN (
               SELECT did, rkey FROM (
                 SELECT did, rkey, ROW_NUMBER() OVER (PARTITION BY did ORDER BY created_ms DESC, rkey DESC) AS rn
                 FROM network_logs)
               WHERE rn > ?)`,
          ).run(cap).changes,
        ),
      // Favorites and Watchlist adds: the same window, tracking and cap (per kind).
      () => Number(q("DELETE FROM network_events WHERE created_ms < ?").run(minCreatedMs).changes),
      () => Number(q(`DELETE FROM network_events WHERE NOT ${TRACKED("network_events.did")}`).run().changes),
      () =>
        Number(
          q(
            `DELETE FROM network_events WHERE (did, collection, rkey) IN (
               SELECT did, collection, rkey FROM (
                 SELECT did, collection, rkey, ROW_NUMBER() OVER (PARTITION BY did, kind ORDER BY created_ms DESC, rkey DESC) AS rn
                 FROM network_events)
               WHERE rn > ?)`,
          ).run(cap).changes,
        ),
    ];
  }

  return {
    // --- accounts and their catch-ups -----------------------------------------

    /**
     * Registers an account seen with tvlog logs (`logs`, the default: the
     * feed, discovery, a catch-up that found records), or only followed on
     * tvlog by someone here (`logs` false: tracked, but not a member of the
     * directory until it is seen with records). True when it is new.
     */
    networkAccountSeen(did: string, now: number, logs = true): boolean {
      const r = q(
        "INSERT OR IGNORE INTO network_accounts (did, first_seen_at, logs_seen) VALUES (?, ?, ?)",
      ).run(did, now, logs ? 1 : 0);
      if (Number(r.changes) > 0) return true;
      if (logs) q("UPDATE network_accounts SET logs_seen = 1 WHERE did = ? AND logs_seen = 0").run(did);
      return false;
    },

    /** Accounts whose catch-up is due: pending, or failed and past the retry delay. */
    networkCatchupsDue(now: number, retryMs: number, maxAttempts: number, limit: number): string[] {
      return didsOf(
        q(
          `SELECT did FROM network_accounts
           WHERE catchup_state = 'pending'
              OR (catchup_state = 'failed' AND catchup_attempts < ? AND COALESCE(catchup_at, 0) <= ?)
           ORDER BY first_seen_at LIMIT ?`,
        ).all(maxAttempts, now - retryMs, limit),
      );
    },

    markNetworkCatchup(did: string, ok: boolean, now: number): void {
      q(
        `UPDATE network_accounts SET catchup_state = ?, catchup_at = ?,
           catchup_attempts = CASE WHEN ? THEN 0 ELSE catchup_attempts + 1 END
         WHERE did = ?`,
      ).run(ok ? "done" : "failed", now, ok ? 1 : 0, did);
    },

    /** After a stream gap: the followed accounts' recent logs are re-read (rate-limited by the caller). */
    requeueNetworkCatchups(): number {
      return Number(
        q(
          `UPDATE network_accounts SET catchup_state = 'pending', catchup_attempts = 0
           WHERE catchup_state != 'idle'
             AND ${TRACKED("network_accounts.did")}`,
        ).run().changes,
      );
    },

    /** Is `did` tracked (TRACKED: some viewer here follows it on tvlog)? Only those accounts' logs are stored. */
    isFollowed(did: string): boolean {
      return q(`SELECT 1 WHERE ${TRACKED("?1")}`).get(did) !== undefined;
    },

    /** Known accounts this viewer follows that were never caught up: queue them. */
    queueFollowedCatchups(viewer: string): number {
      return Number(
        q(
          `UPDATE network_accounts SET catchup_state = 'pending', catchup_attempts = 0
           WHERE catchup_state = 'idle'
             AND did IN (SELECT did FROM follows WHERE viewer = ?)`,
        ).run(viewer).changes,
      );
    },

    /** Every known, never-caught-up tracked account: queue it. */
    queueAllFollowedCatchups(): number {
      return Number(
        q(
          `UPDATE network_accounts SET catchup_state = 'pending', catchup_attempts = 0
           WHERE catchup_state = 'idle'
             AND ${TRACKED("network_accounts.did")}`,
        ).run().changes,
      );
    },

    /** Marks a followed account seen live but never caught up as due for its catch-up. */
    queueCatchup(did: string): boolean {
      return (
        Number(
          q(
            "UPDATE network_accounts SET catchup_state = 'pending', catchup_attempts = 0 WHERE did = ? AND catchup_state = 'idle'",
          ).run(did).changes,
        ) > 0
      );
    },

    // --- the row's follow set ----------------------------------------------------

    /**
     * Sets the viewer's tvlog follows in the Activity row's follow set
     * (via = 2; since v11 the set holds nothing else) to exactly `dids`.
     * Returns how many rows changed.
     */
    setTvlogRowFollows(viewer: string, dids: string[]): number {
      return tx(() => {
        const want = new Set(dids);
        let n = 0;
        const have = didsOf(q("SELECT did FROM follows WHERE viewer = ? AND (via & 2) != 0").all(viewer));
        for (const did of have) {
          if (want.has(did)) {
            want.delete(did);
            continue;
          }
          q("UPDATE follows SET via = via & ~2 WHERE viewer = ? AND did = ?").run(viewer, did);
          n++;
        }
        q("DELETE FROM follows WHERE viewer = ? AND via = 0").run(viewer);
        const ins = q(
          `INSERT INTO follows (viewer, did, via) VALUES (?, ?, 2)
           ON CONFLICT (viewer, did) DO UPDATE SET via = via | 2`,
        );
        for (const d of want) {
          ins.run(viewer, d);
          n++;
        }
        return n;
      });
    },

    /** Whether the viewer has any follow in the Activity row's set. */
    hasRowFollows(viewer: string): boolean {
      return q("SELECT 1 FROM follows WHERE viewer = ? LIMIT 1").get(viewer) !== undefined;
    },

    // --- logs ------------------------------------------------------------------------

    /**
     * Inserts or replaces one log (a create or update on the stream). Trims the
     * account back to `cap` rows once it is `slack` over, so a burst costs one
     * prune per `slack` inserts.
     */
    networkUpsert(did: string, row: NetworkLog, now: number, cap: number, slack = 20): "inserted" | "updated" | "unchanged" {
      return tx(() => {
        const prev = q(
          `SELECT tmdb_id, season, episode, watched_ms, watched_precision, created_ms, note, rewatch
           FROM network_logs WHERE did = ? AND rkey = ?`,
        ).get(did, row.rkey);
        if (
          prev &&
          prev.tmdb_id === row.tmdbId &&
          prev.season === row.season &&
          prev.episode === row.episode &&
          prev.watched_ms === row.watchedMs &&
          (prev.watched_precision ?? null) === row.watchedAtPrecision &&
          prev.created_ms === row.createdMs &&
          (prev.note ?? null) === (row.note ?? null) &&
          prev.rewatch === (row.rewatch ? 1 : 0)
        ) {
          return "unchanged";
        }
        upsertNetworkRow(did, row, now);
        if (!prev) trimNetworkAccount(did, cap, slack);
        return prev ? "updated" : "inserted";
      });
    },

    networkDelete(did: string, rkey: string): boolean {
      return Number(q("DELETE FROM network_logs WHERE did = ? AND rkey = ?").run(did, rkey).changes) > 0;
    },

    /**
     * A catch-up read of the account's newest records (`seen`: every rkey the
     * read returned, kept or not; `rows`: the ones to keep). Rows the read
     * should have returned but didn't were deleted on the PDS: everything when
     * the read reached the end of the collection (`complete`), else everything
     * from its oldest rkey up. rkeys compare as strings, like the PDS's order.
     */
    networkCatchUp(
      did: string,
      rows: NetworkLog[],
      seen: string[],
      complete: boolean,
      now: number,
      cap: number,
    ): { kept: number; removed: number } {
      return tx(() => {
        const seenSet = new Set(seen);
        const oldest = seen.reduce<string | null>((m, k) => (m === null || k < m ? k : m), null);
        let removed = 0;
        const existing = q("SELECT rkey FROM network_logs WHERE did = ?").all(did) as { rkey: string }[];
        const del = q("DELETE FROM network_logs WHERE did = ? AND rkey = ?");
        for (const { rkey } of existing) {
          if (seenSet.has(rkey)) continue;
          if (complete || (oldest !== null && rkey >= oldest)) {
            removed += Number(del.run(did, rkey).changes);
          }
        }
        for (const r of rows) upsertNetworkRow(did, r, now);
        trimNetworkAccount(did, cap, 0);
        return { kept: rows.length, removed };
      });
    },

    /** Accounts in network_logs (to know whose profile is worth fetching). */
    networkHasRows(did: string): boolean {
      return q("SELECT 1 FROM network_logs WHERE did = ? LIMIT 1").get(did) !== undefined;
    },

    // --- favorites and Watchlist adds (schema v12) -----------------------------------

    /** One favorite / Watchlist add of a followed account (a create or an update). */
    networkEventUpsert(did: string, collection: string, row: NetworkEvent, now: number): void {
      q(
        `INSERT INTO network_events (did, collection, rkey, kind, tmdb_id, season, episode, created_ms, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (did, collection, rkey) DO UPDATE SET kind = excluded.kind, tmdb_id = excluded.tmdb_id,
           season = excluded.season, episode = excluded.episode, created_ms = excluded.created_ms, indexed_at = excluded.indexed_at`,
      ).run(did, collection, row.rkey, row.kind, row.tmdbId, row.season, row.episode, row.createdMs, now);
    },

    networkEventHas(did: string, collection: string, rkey: string): boolean {
      return q("SELECT 1 FROM network_events WHERE did = ? AND collection = ? AND rkey = ?").get(did, collection, rkey) !== undefined;
    },

    networkEventDelete(did: string, collection: string, rkey: string): boolean {
      return Number(q("DELETE FROM network_events WHERE did = ? AND collection = ? AND rkey = ?").run(did, collection, rkey).changes) > 0;
    },

    /** A catch-up page of one collection: exactly these events kept for it (recent, not a burst). */
    networkEventsReplace(did: string, collection: string, rows: NetworkEvent[], now: number): void {
      tx(() => {
        q("DELETE FROM network_events WHERE did = ? AND collection = ?").run(did, collection);
        const ins = q(
          `INSERT OR REPLACE INTO network_events (did, collection, rkey, kind, tmdb_id, season, episode, created_ms, indexed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const r of rows) ins.run(did, collection, r.rkey, r.kind, r.tmdbId, r.season, r.episode, r.createdMs, now);
      });
    },

    // --- the viewer's row --------------------------------------------------------

    /**
     * THE friends query: the newest logs (by createdAt) of accounts `viewer`
     * follows, the viewer excluded, newest first. One indexed query: the
     * viewer's follows (primary key range) drive per-account index ranges on
     * network_logs (did, created_ms DESC).
     */
    friendsCandidates(viewer: string, minCreatedMs: number, limit: number): FriendLog[] {
      return (
        q(
          `SELECT l.did, l.rkey, l.tmdb_id, l.season, l.episode, l.watched_ms, l.created_ms
           FROM follows f CROSS JOIN network_logs l ON l.did = f.did
           WHERE f.viewer = ? AND f.did != ? AND l.created_ms >= ?
           ORDER BY l.created_ms DESC, l.rkey DESC
           LIMIT ?`,
        ).all(viewer, viewer, minCreatedMs, limit) as {
          did: string;
          rkey: string;
          tmdb_id: number;
          season: number;
          episode: number;
          watched_ms: number;
          created_ms: number;
        }[]
      ).map((r) => ({
        did: r.did,
        rkey: r.rkey,
        tmdbId: r.tmdb_id,
        season: r.season,
        episode: r.episode,
        watchedMs: r.watched_ms,
        createdMs: r.created_ms,
      }));
    },

    /** The events of accounts `viewer` follows (the row's set), newest first. */
    friendsEvents(viewer: string, minCreatedMs: number, limit: number): (NetworkEvent & { did: string })[] {
      return (
        q(
          `SELECT e.did, e.rkey, e.kind, e.tmdb_id, e.season, e.episode, e.created_ms
           FROM follows f CROSS JOIN network_events e ON e.did = f.did
           WHERE f.viewer = ? AND f.did != ? AND e.created_ms >= ?
           ORDER BY e.created_ms DESC, e.rkey DESC LIMIT ?`,
        ).all(viewer, viewer, minCreatedMs, limit) as {
          did: string;
          rkey: string;
          kind: string;
          tmdb_id: number;
          season: number | null;
          episode: number | null;
          created_ms: number;
        }[]
      ).map((r) => ({
        did: r.did,
        rkey: r.rkey,
        kind: r.kind === "watchlist" ? ("watchlist" as const) : ("favorite" as const),
        tmdbId: r.tmdb_id,
        season: r.season,
        episode: r.episode,
        createdMs: r.created_ms,
      }));
    },

    /**
     * Glyphs for an item without fetching any text: has any of these logs a
     * public note, is any a rewatch (network_logs), and has `did` favorited
     * the show, this season, or one of these episodes (their full favorites
     * when the index holds them, else the recent ones on the network feed).
     */
    itemFlags(
      did: string,
      rkeys: string[],
      tmdbId: number,
      episodes: { season: number; episode: number }[],
    ): { note: boolean; rewatch: boolean; heart: boolean; heartEpisode: boolean } {
      let note = false;
      let rewatch = false;
      const st = q("SELECT note IS NOT NULL AS n, rewatch FROM network_logs WHERE did = ? AND rkey = ?");
      for (const k of rkeys) {
        const r = st.get(did, k) as { n: number; rewatch: number } | undefined;
        if (r?.n) note = true;
        if (r?.rewatch) rewatch = true;
      }
      const favs = (table: string) =>
        q(`SELECT season, episode FROM ${table} WHERE did = ? AND tmdb_id = ?${table === "network_events" ? " AND kind = 'favorite'" : ""}`).all(
          did,
          tmdbId,
        ) as { season: number | null; episode: number | null }[];
      const all = [...favs("favorites"), ...favs("network_events")];
      const heart = all.some(
        (f) => f.season === null || episodes.some((e) => e.season === f.season && (f.episode === null || f.episode === e.episode)),
      );
      // One of these very episodes (not just the show or a season).
      const heartEpisode = all.some((f) => f.episode !== null && episodes.some((e) => e.season === f.season && e.episode === f.episode));
      return { note, rewatch, heart, heartEpisode };
    },

    /** Public notes of these kept logs (`did/rkey` → text), those that have one. */
    networkNotes(keys: { did: string; rkey: string }[]): Map<string, string> {
      const out = new Map<string, string>();
      const st = q("SELECT note FROM network_logs WHERE did = ? AND rkey = ? AND note IS NOT NULL");
      for (const k of keys) {
        const r = st.get(k.did, k.rkey) as { note: string } | undefined;
        if (r?.note) out.set(`${k.did}/${k.rkey}`, r.note);
      }
      return out;
    },

    // --- retention and counts ------------------------------------------------------

    /**
     * Retention: rows older than `minCreatedMs`, each account past its newest
     * `cap`, and every row of an account no longer TRACKED (it goes back to
     * idle, so a later follow catches it up again).
     */
    pruneNetwork(minCreatedMs: number, cap: number): number {
      return tx(() => pruneSteps(minCreatedMs, cap).reduce((n, step) => n + step(), 0));
    },

    /**
     * pruneNetwork as separate statements, each its own transaction when run
     * on its own: the caller yields between them (the first run after a
     * start reads cold pages and is the slow one).
     */
    pruneNetworkSteps(minCreatedMs: number, cap: number): (() => number)[] {
      return pruneSteps(minCreatedMs, cap).map((step) => () => tx(step));
    },

    /**
     * Drops Bluesky follow lists not refreshed since `before` (an opted-in
     * viewer who hasn't visited: read again on their next visit), and
     * profiles of accounts with no rows left. tvlog follows stay.
     */
    pruneFriendsCaches(followsBefore: number, profilesBefore: number): { followLists: number; profiles: number } {
      return tx(() => {
        const stale = (q("SELECT viewer FROM follow_lists WHERE fetched_at < ?").all(followsBefore) as { viewer: string }[]).map(
          (r) => r.viewer,
        );
        for (const v of stale) {
          q("DELETE FROM bsky_follows WHERE viewer = ?").run(v);
          q("DELETE FROM follow_lists WHERE viewer = ?").run(v);
        }
        // Members of the directory (signed in here, or seen with tvlog
        // records) keep their row: it is the search's whole source.
        const profiles = Number(
          q(
            `DELETE FROM network_profiles
             WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.did = network_profiles.did)
               AND NOT EXISTS (SELECT 1 FROM network_accounts n WHERE n.did = network_profiles.did AND n.logs_seen = 1)
               -- Authors of the Popfeed notes shown here keep theirs (name and avatar on the rows).
               AND NOT EXISTS (SELECT 1 FROM pf_notes p WHERE p.did = network_profiles.did)
               AND (fetched_at < ?
                 OR (NOT EXISTS (SELECT 1 FROM network_logs l WHERE l.did = network_profiles.did)
                   AND NOT EXISTS (SELECT 1 FROM tv_follows t WHERE t.subject = network_profiles.did OR t.did = network_profiles.did)))`,
          ).run(profilesBefore).changes,
        );
        return { followLists: stale.length, profiles };
      });
    },

    networkCounts(): {
      accounts: number;
      rows: number;
      profiles: number;
      followLists: number;
      catchupsPending: number;
      bskySuggestOn: number;
      dismissed: number;
    } {
      const n = (sql: string) => countOf(q(sql).get());
      return {
        accounts: n("SELECT COUNT(*) AS n FROM network_accounts"),
        rows: n("SELECT COUNT(*) AS n FROM network_logs"),
        profiles: n("SELECT COUNT(*) AS n FROM network_profiles"),
        followLists: n("SELECT COUNT(*) AS n FROM follow_lists"),
        catchupsPending: n("SELECT COUNT(*) AS n FROM network_accounts WHERE catchup_state = 'pending'"),
        bskySuggestOn: n("SELECT COUNT(*) AS n FROM suggest_prefs WHERE bluesky = 'on'"),
        dismissed: n("SELECT COUNT(*) AS n FROM suggest_dismissed WHERE dismissed_at IS NOT NULL"),
      };
    },
  };

  function upsertNetworkRow(did: string, row: NetworkLog, now: number): void {
    q(
      `INSERT INTO network_logs (did, rkey, tmdb_id, season, episode, watched_ms, watched_precision, created_ms, indexed_at, note, rewatch)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (did, rkey) DO UPDATE SET tmdb_id = excluded.tmdb_id, season = excluded.season,
         episode = excluded.episode, watched_ms = excluded.watched_ms,
         watched_precision = excluded.watched_precision, created_ms = excluded.created_ms,
         indexed_at = excluded.indexed_at, note = excluded.note, rewatch = excluded.rewatch`,
    ).run(did, row.rkey, row.tmdbId, row.season, row.episode, row.watchedMs, row.watchedAtPrecision, row.createdMs, now, row.note ?? null, row.rewatch ? 1 : 0);
  }

  // Keeps the account's newest `cap` rows once it is more than `slack` over.
  function trimNetworkAccount(did: string, cap: number, slack: number): void {
    const n = countOf(q("SELECT COUNT(*) AS n FROM network_logs WHERE did = ?").get(did));
    if (n <= cap + slack) return;
    q(
      `DELETE FROM network_logs WHERE did = ? AND rkey IN (
         SELECT rkey FROM network_logs WHERE did = ? ORDER BY created_ms DESC, rkey DESC LIMIT -1 OFFSET ?)`,
    ).run(did, did, cap);
  }
}
