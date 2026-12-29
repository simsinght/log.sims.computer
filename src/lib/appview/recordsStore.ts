/**
 * Record indexing: the raw copy of every indexed record (records), the
 * rows derived from each (watches + watch_tags, list_items +
 * list_item_episodes, lists, favorites, tv_follows, the tvlog name in
 * network_profiles), live writes (Jetstream, write-through), backfill
 * staging (backfill_stage) and the index diagnostics. The only writer of
 * the derived tables the other modules read. Mixed into the Store by
 * ./store.ts, which hands it `bump` (the per-account change generation).
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import {
  FOLLOW,
  LIST,
  RATING,
  LIST_ITEM,
  SETTINGS,
  SETTINGS_KEY,
  WATCH,
  WATCHLIST_ITEM,
  deriveFavorite,
  deriveFollow,
  deriveList,
  deriveRating,
  deriveListItem,
  deriveSettingsName,
  deriveWatch,
  deriveWatchlistItem,
  type ListItemRow,
  type WatchRow,
} from "./derive.ts";
import { FAVORITE_COLLECTIONS, favoriteKind, isFavoriteCollection } from "../favorites.ts";
import { setTvName } from "./membersStore.ts";
import { countOf, type Q, type Tx } from "./storeRows.ts";

export type Source = "repo" | "space";

export interface StagedRecord {
  collection: string;
  rkey: string;
  cid: string;
  source: Source;
  value: unknown;
}

export type ApplyResult = "inserted" | "updated" | "unchanged" | "skipped";

/** The main tables' row counts (metrics gauges), as statements another connection can run too. */
export const TABLE_COUNT_SQL = {
  accounts: "SELECT COUNT(*) AS n FROM accounts",
  records: "SELECT COUNT(*) AS n FROM records",
  watches: "SELECT COUNT(*) AS n FROM watches",
  listItems: "SELECT COUNT(*) AS n FROM list_items",
  lists: "SELECT COUNT(*) AS n FROM lists",
  privateNotes: "SELECT COUNT(*) AS n FROM private_notes",
  favorites: "SELECT COUNT(*) AS n FROM favorites",
  follows: "SELECT COUNT(*) AS n FROM tv_follows",
  ratings: "SELECT COUNT(*) AS n FROM ratings",
} as const;
export type TableCounts = Record<keyof typeof TABLE_COUNT_SQL, number>;

export type CommitCounts = { inserted: number; updated: number; unchanged: number; deleted: number };

/**
 * Rows per transaction of a chunked stage commit (commitStageChunked).
 * Measured on a recent laptop: ~12 µs a staged row inserted with its derived
 * rows, so 250 rows hold the loop ~3 ms here and ~45 ms on a server 15x
 * slower; the whole 12,000-record backfill was one ~140 ms (~2 s there).
 */
export const COMMIT_CHUNK = 250;

// CIDs from the SDK serialize as {"/": "..."}; listRecords/Jetstream JSON uses
// {"$link": "..."}. Store one form so raw JSON is comparable across sources.
function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const keys = Object.keys(v);
      if (keys.length === 1 && keys[0] === "/" && typeof v["/"] === "string") {
        return { $link: v["/"] };
      }
    }
    return v;
  });
}

export function recordsStore(q: Q, tx: Tx, bump: (did: string) => void) {
  // --- derived rows --------------------------------------------------------

  function deleteDerived(did: string, collection: string, rkey: string): void {
    if (collection === WATCH) {
      q("DELETE FROM watches WHERE did = ? AND rkey = ?").run(did, rkey);
      q("DELETE FROM watch_tags WHERE did = ? AND rkey = ?").run(did, rkey);
    } else if (collection === LIST_ITEM || collection === WATCHLIST_ITEM) {
      q("DELETE FROM list_items WHERE did = ? AND collection = ? AND rkey = ?").run(
        did,
        collection,
        rkey,
      );
      if (collection === LIST_ITEM) {
        q("DELETE FROM list_item_episodes WHERE did = ? AND rkey = ?").run(did, rkey);
      }
    } else if (collection === LIST) {
      q("DELETE FROM lists WHERE did = ? AND rkey = ?").run(did, rkey);
    } else if (isFavoriteCollection(collection)) {
      q("DELETE FROM favorites WHERE did = ? AND collection = ? AND rkey = ?").run(did, collection, rkey);
    } else if (collection === FOLLOW) {
      q("DELETE FROM tv_follows WHERE did = ? AND rkey = ?").run(did, rkey);
    } else if (collection === RATING) {
      q("DELETE FROM ratings WHERE did = ? AND rkey = ?").run(did, rkey);
    } else if (collection === SETTINGS) {
      if (rkey === SETTINGS_KEY) setTvName(q, did, null, Date.now());
    }
  }

  function insertWatch(did: string, w: WatchRow): void {
    q(
      `INSERT INTO watches (did, rkey, tmdb_id, media_type, season, episode,
         watched_at, watched_ms, watched_precision, rewatch, tags, note, has_note,
         subject_uri, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      did,
      w.rkey,
      w.tmdbId,
      w.mediaType,
      w.season,
      w.episode,
      w.watchedAt,
      w.watchedMs,
      w.watchedAtPrecision,
      w.rewatch ? 1 : 0,
      JSON.stringify(w.tags),
      w.note,
      w.note ? 1 : 0,
      w.subjectUri,
      w.createdAt,
    );
    const tagStmt = q("INSERT OR IGNORE INTO watch_tags (did, rkey, tag) VALUES (?, ?, ?)");
    for (const t of w.tags) tagStmt.run(did, w.rkey, t);
  }

  function insertListItem(did: string, collection: string, r: ListItemRow): void {
    q(
      `INSERT INTO list_items (did, collection, rkey, kind, list_type, list_uri,
         creative_work_type, tmdb_id, imdb_id, title, poster_url, release_date,
         added_at, added_ms, episode_count, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      did,
      collection,
      r.rkey,
      r.kind,
      r.listType,
      r.listUri,
      r.creativeWorkType,
      r.tmdbId,
      r.imdbId,
      r.title,
      r.posterUrl,
      r.releaseDate,
      r.addedAt,
      r.addedMs,
      r.episodes.length,
      r.position,
    );
    const ep = q(
      `INSERT OR IGNORE INTO list_item_episodes (did, rkey, season, episode, episode_tmdb_id)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const e of r.episodes) ep.run(did, r.rkey, e.season, e.episode, e.tmdbId);
  }

  function insertDerived(did: string, collection: string, rkey: string, value: unknown): void {
    if (collection === WATCH) {
      const w = deriveWatch(rkey, value);
      if (w) insertWatch(did, w);
    } else if (collection === LIST_ITEM) {
      const r = deriveListItem(rkey, value);
      if (r) insertListItem(did, collection, r);
    } else if (collection === WATCHLIST_ITEM) {
      const r = deriveWatchlistItem(rkey, value);
      if (r) insertListItem(did, collection, r);
    } else if (isFavoriteCollection(collection)) {
      const f = deriveFavorite(rkey, value, collection);
      if (f) {
        q(
          `INSERT INTO favorites (did, rkey, tmdb_id, season, episode, title, poster_url,
             created_at, created_ms, position, kind, collection)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          did,
          f.rkey,
          f.tmdbId,
          f.season,
          f.episode,
          f.title,
          f.posterUrl,
          f.createdAt,
          f.createdMs,
          f.position,
          favoriteKind(f),
          collection,
        );
      }
    } else if (collection === FOLLOW) {
      const f = deriveFollow(rkey, value);
      if (f && f.subject !== did) {
        q("INSERT INTO tv_follows (did, rkey, subject, created_ms) VALUES (?, ?, ?, ?)").run(
          did,
          f.rkey,
          f.subject,
          f.createdMs,
        );
      }
    } else if (collection === RATING) {
      const r = deriveRating(rkey, value);
      if (r) {
        q(
          `INSERT INTO ratings (did, rkey, tmdb_id, season, episode, rating, finished_at, finished_precision,
             review, title, created_at, updated_at, updated_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          did,
          r.rkey,
          r.tmdbId,
          r.season,
          r.episode,
          r.rating,
          r.finishedAt || null,
          r.finishedAtPrecision ?? null,
          r.review,
          r.title,
          r.createdAt,
          r.updatedAt,
          r.updatedMs,
        );
      }
    } else if (collection === SETTINGS) {
      const name = deriveSettingsName(rkey, value);
      if (name !== undefined) setTvName(q, did, name, Date.now());
    } else if (collection === LIST) {
      const l = deriveList(rkey, value);
      if (l) {
        q(
          "INSERT INTO lists (did, rkey, list_type, name, created_at) VALUES (?, ?, ?, ?, ?)",
        ).run(did, l.rkey, l.listType, l.name, l.createdAt);
      }
    }
  }

  // --- record writes -------------------------------------------------------

  function upsertRecordRaw(
    did: string,
    collection: string,
    rkey: string,
    cid: string,
    source: Source,
    json: string,
    // The record's value, or how to get it (a staged row parses its JSON
    // only when its cid changed: most of a reconcile is unchanged).
    value: unknown | (() => unknown),
  ): ApplyResult {
    const prev = q(
      "SELECT cid, source FROM records WHERE did = ? AND collection = ? AND rkey = ?",
    ).get(did, collection, rkey) as { cid: string; source: string } | undefined;
    if (prev && prev.cid === cid && prev.source === source) return "unchanged";
    bump(did);
    q(
      `INSERT INTO records (did, collection, rkey, cid, source, json, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (did, collection, rkey) DO UPDATE SET
         cid = excluded.cid, source = excluded.source, json = excluded.json,
         indexed_at = excluded.indexed_at`,
    ).run(did, collection, rkey, cid, source, json, Date.now());
    deleteDerived(did, collection, rkey);
    insertDerived(did, collection, rkey, typeof value === "function" ? (value as () => unknown)() : value);
    return prev ? "updated" : "inserted";
  }

  function deleteRecordRaw(did: string, collection: string, rkey: string): boolean {
    const res = q("DELETE FROM records WHERE did = ? AND collection = ? AND rkey = ?").run(
      did,
      collection,
      rkey,
    );
    deleteDerived(did, collection, rkey);
    if (Number(res.changes) > 0) bump(did);
    return Number(res.changes) > 0;
  }

  /**
   * A stage commit as steps: step(n) does at most n rows' work (n staged
   * rows upserted, or n stale rows deleted) and says whether there is more;
   * the last step clears the stage and writes the account's markers. The
   * caller runs each step in a transaction (one for all of them, or one
   * each).
   */
  function stageCommit(
    did: string,
    collections: string[],
    skip: Set<string>,
    stats: { pages: number; ms: number; at: number },
  ) {
    const counts: CommitCounts = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
    const keep = new Set<string>();
    let phase: "upsert" | "delete" | "finish" | "done" = "upsert";
    // The delete walk: which collection, and the last rkey looked at in it.
    let ci = 0;
    let afterRkey = "";

    // Staged rows are taken from the front of the stage (its primary key
    // order) and deleted from it as they are applied, so each step reads
    // and clears only its own rows and the last step has no big delete.
    function upsertSome(n: number): void {
      const limit = Number.isFinite(n) ? n : -1;
      const page = q(
        `SELECT collection, rkey, cid, source, json FROM backfill_stage
         WHERE did = ? ORDER BY collection, rkey LIMIT ?`,
      ).all(did, limit) as { collection: string; rkey: string; cid: string; source: Source; json: string }[];
      for (const r of page) {
        const key = `${r.collection}/${r.rkey}`;
        keep.add(key);
        if (skip.has(key)) continue;
        const res = upsertRecordRaw(did, r.collection, r.rkey, r.cid, r.source, r.json, () => JSON.parse(r.json));
        counts[res === "skipped" ? "unchanged" : res]++;
      }
      if (page.length > 0) {
        const last = page[page.length - 1];
        q("DELETE FROM backfill_stage WHERE did = ? AND (collection, rkey) <= (?, ?)").run(did, last.collection, last.rkey);
      }
      if (limit < 0 || page.length < limit) phase = "delete";
    }

    // Indexed records of the swapped collections that weren't staged, a page
    // of rkeys at a time (looking is cheaper than deleting: 4n per step).
    function deleteSome(n: number): void {
      const limit = Number.isFinite(n) ? n * 4 : -1;
      while (ci < collections.length) {
        const c = collections[ci];
        const page = q(
          "SELECT rkey FROM records WHERE did = ? AND collection = ? AND rkey > ? ORDER BY rkey LIMIT ?",
        ).all(did, c, afterRkey, limit) as { rkey: string }[];
        for (const { rkey } of page) {
          const key = `${c}/${rkey}`;
          // skip is read now, not when the stage was: a live write may have touched it since.
          if (keep.has(key) || skip.has(key)) continue;
          if (deleteRecordRaw(did, c, rkey)) counts.deleted++;
        }
        if (limit >= 0 && page.length === limit) {
          afterRkey = page[page.length - 1].rkey;
          return;
        }
        ci++;
        afterRkey = "";
        if (limit >= 0) return;
      }
      phase = "finish";
    }

    function finish(): void {
      // Normally empty by now; anything left (none expected) goes.
      q("DELETE FROM backfill_stage WHERE did = ?").run(did);
      if (FAVORITE_COLLECTIONS.every((c) => collections.includes(c))) {
        q("UPDATE accounts SET favorites_indexed_at = ? WHERE did = ?").run(stats.at, did);
      }
      if (collections.includes(FOLLOW)) {
        q("UPDATE accounts SET follows_indexed_at = ? WHERE did = ?").run(stats.at, did);
      }
      if (collections.includes(RATING)) {
        q("UPDATE accounts SET ratings_indexed_at = ? WHERE did = ?").run(stats.at, did);
      }
      if (collections.includes(SETTINGS)) {
        // No settings record at all: no tvlog name (whatever was read before).
        const has = q("SELECT 1 FROM records WHERE did = ? AND collection = ? LIMIT 1").get(did, SETTINGS);
        if (!has) q("UPDATE network_profiles SET tv_display_name = NULL, tv_name_lc = NULL, tv_checked_at = ? WHERE did = ?").run(stats.at, did);
        q("UPDATE accounts SET settings_indexed_at = ? WHERE did = ?").run(stats.at, did);
      }
      q(
        `UPDATE accounts SET backfill_state = 'complete', backfill_completed_at = ?,
           last_reconcile_at = ?, backfill_error = NULL, backfill_pages = ?, backfill_ms = ?
         WHERE did = ?`,
      ).run(stats.at, stats.at, stats.pages, stats.ms, did);
      phase = "done";
    }

    return {
      counts,
      /** At most `n` rows' work; true while there is more. */
      step(n: number): boolean {
        if (phase === "upsert") upsertSome(n);
        else if (phase === "delete") deleteSome(n);
        else if (phase === "finish") finish();
        return phase !== "done";
      },
    };
  }

  return {
    // --- live writes (Jetstream, write-through) ----------------------------

    applyUpsert(
      did: string,
      collection: string,
      rkey: string,
      cid: string,
      source: Source,
      value: unknown,
    ): ApplyResult {
      return tx(() => upsertRecordRaw(did, collection, rkey, cid, source, toJson(value), () => value));
    },

    applyDelete(did: string, collection: string, rkey: string): boolean {
      return tx(() => deleteRecordRaw(did, collection, rkey));
    },

    // --- backfill staging --------------------------------------------------

    clearStage(did: string): void {
      q("DELETE FROM backfill_stage WHERE did = ?").run(did);
    },

    stagePage(did: string, rows: StagedRecord[]): void {
      tx(() => {
        const s = q(
          `INSERT OR REPLACE INTO backfill_stage (did, collection, rkey, cid, source, json)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const r of rows) s.run(did, r.collection, r.rkey, r.cid, r.source, toJson(r.value));
      }, "stage");
    },

    /**
     * Replaces the account's rows for `collections` with what was staged, in
     * one transaction: staged records are upserted (re-derived only when the
     * cid changed), indexed records that weren't staged are deleted. Keys in
     * `skip` (touched by a live write while the backfill ran) are left as
     * the live write put them. The checks' form; a backfill uses
     * commitStageChunked, which bounds how long the event loop is held.
     */
    commitStage(
      did: string,
      collections: string[],
      skip: Set<string>,
      stats: { pages: number; ms: number; at: number },
    ): CommitCounts {
      return tx(() => {
        const c = stageCommit(did, collections, skip, stats);
        while (c.step(Infinity)) {
          // one transaction, all of it
        }
        return c.counts;
      }, "commit");
    },

    /**
     * commitStage in short transactions of at most `chunk` rows each, with
     * `pause()` (a setImmediate) between them, so a 12,000-record backfill
     * never holds the event loop for more than one chunk: requests,
     * Jetstream and live writes run in between. Not atomic, and doesn't need
     * to be:
     *   - a first backfill isn't read until it completes (readiness needs
     *     backfill_completed_at, set by the last transaction with the
     *     account's markers);
     *   - a re-read changes rows the index already serves one record at a
     *     time, as Jetstream does, and deletions of records gone from the
     *     PDS come last (as before: at the end);
     *   - a live write during the commit adds its key to `skip`, which is
     *     read at every row, so a later chunk leaves it as the live write put
     *     it, and an earlier chunk's row is simply overwritten by it;
     *   - a crash part-way leaves backfill_state 'running' (set when the
     *     backfill started; 'complete' only in the last transaction), so the
     *     account's next request runs the backfill again ("initial"), and
     *     the leftover stage is cleared by it.
     */
    async commitStageChunked(
      did: string,
      collections: string[],
      skip: Set<string>,
      stats: { pages: number; ms: number; at: number },
      opts: { chunk?: number; pause?: () => Promise<void> } = {},
    ): Promise<CommitCounts> {
      const chunk = Math.max(1, opts.chunk ?? COMMIT_CHUNK);
      const pause = opts.pause ?? (() => new Promise<void>((r) => setImmediate(r)));
      const c = stageCommit(did, collections, skip, stats);
      while (tx(() => c.step(chunk), "commit")) await pause();
      return c.counts;
    },

    // --- diagnostics -------------------------------------------------------

    /** Row counts of the main tables, for the resource metrics (src/lib/metrics). */
    tableCounts(): TableCounts {
      const out = {} as TableCounts;
      for (const [k, sql] of Object.entries(TABLE_COUNT_SQL)) out[k as keyof TableCounts] = countOf(q(sql).get());
      return out;
    },

    recordCounts(did: string): Record<string, number> {
      const rows = q(
        "SELECT collection, COUNT(*) AS n FROM records WHERE did = ? GROUP BY collection",
      ).all(did) as { collection: string; n: number }[];
      return Object.fromEntries(rows.map((r) => [r.collection, r.n]));
    },

    derivedCounts(did: string): { watches: number; tvEpisodeWatches: number; notes: number; listItems: number; lists: number } {
      const one = (sql: string) => countOf(q(sql).get(did));
      return {
        watches: one("SELECT COUNT(*) AS n FROM watches WHERE did = ?"),
        tvEpisodeWatches: one(
          `SELECT COUNT(*) AS n FROM watches WHERE did = ? AND media_type = 'tv'
             AND season IS NOT NULL AND episode IS NOT NULL AND tmdb_id != ''`,
        ),
        notes: one("SELECT COUNT(*) AS n FROM watches WHERE did = ? AND has_note = 1"),
        listItems: one("SELECT COUNT(*) AS n FROM list_items WHERE did = ?"),
        lists: one("SELECT COUNT(*) AS n FROM lists WHERE did = ?"),
      };
    },

    /** rkey + cid of every indexed record in one collection, rkey-sorted. */
    recordKeys(did: string, collection: string): { rkey: string; cid: string }[] {
      return q(
        "SELECT rkey, cid FROM records WHERE did = ? AND collection = ? ORDER BY rkey",
      ).all(did, collection) as { rkey: string; cid: string }[];
    },

    /** One stored record's value and CID, or null (the order routes rewrite records from it). */
    recordValue(did: string, collection: string, rkey: string): { cid: string; value: Record<string, unknown> } | null {
      const r = q("SELECT cid, json FROM records WHERE did = ? AND collection = ? AND rkey = ?").get(did, collection, rkey) as
        | { cid: string; json: string }
        | undefined;
      if (!r) return null;
      try {
        const value = JSON.parse(r.json) as unknown;
        return value && typeof value === "object" && !Array.isArray(value) ? { cid: r.cid, value: value as Record<string, unknown> } : null;
      } catch {
        return null;
      }
    },
  };
}
