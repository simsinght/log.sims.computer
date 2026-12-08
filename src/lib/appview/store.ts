/**
 * The appview's ONE SQL module. Every statement the appview runs lives here
 * behind a typed function, so a later move to Postgres (or another driver) is
 * contained to this file. No ORM.
 *
 * Driver: Node's built-in `node:sqlite` (DatabaseSync). Loaded through
 * process.getBuiltinModule so neither the Next bundler nor the importer CLI has
 * to know about it, and nothing native has to build in the Docker image (see
 * docs/architecture.md → Appview for the comparison with better-sqlite3).
 * Synchronous: every call is short and the app is a single process.
 *
 * The file holds users' record contents, including private diary notes. It is
 * created 0600 inside the 0700 data dir, and nothing here logs values.
 *
 * Only relative imports (with .ts extensions), so scripts/appview-check.ts can
 * load it under Node's native TS strip-types.
 */
import fs from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  LIST,
  LIST_ITEM,
  WATCH,
  WATCHLIST_ITEM,
  deriveList,
  deriveListItem,
  deriveWatch,
  deriveWatchlistItem,
  type ListItemRow,
  type WatchRow,
} from "./derive.ts";
import { addMsSince, count } from "../metrics/counters.ts";

export const DRIVER = "node:sqlite";

export type Source = "repo" | "space";
export type RoutingKind = "public" | "space";
export type BackfillState = "never" | "running" | "complete" | "failed";

export interface AccountRow {
  did: string;
  handle: string | null;
  pds: string | null;
  routing: RoutingKind;
  diarySpace: string | null;
  watchlistSpace: string | null;
  addedAt: number;
  backfillState: BackfillState;
  backfillStartedAt: number | null;
  backfillCompletedAt: number | null;
  backfillError: string | null;
  backfillPages: number | null;
  backfillMs: number | null;
  lastReconcileAt: number | null;
}

export interface StagedRecord {
  collection: string;
  rkey: string;
  cid: string;
  source: Source;
  value: unknown;
}

export type ApplyResult = "inserted" | "updated" | "unchanged" | "skipped";

// ---------------------------------------------------------------------------
// Schema (user_version ladder). Append a step; never edit a shipped one.

const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE accounts (
    did TEXT PRIMARY KEY,
    handle TEXT,
    pds TEXT,
    routing TEXT NOT NULL DEFAULT 'public',
    diary_space TEXT,
    watchlist_space TEXT,
    added_at INTEGER NOT NULL,
    backfill_state TEXT NOT NULL DEFAULT 'never',
    backfill_started_at INTEGER,
    backfill_completed_at INTEGER,
    backfill_error TEXT,
    backfill_pages INTEGER,
    backfill_ms INTEGER,
    last_reconcile_at INTEGER
  );

  -- Raw copy of every indexed record (the source for re-deriving rows).
  CREATE TABLE records (
    did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    cid TEXT NOT NULL,
    source TEXT NOT NULL,
    json TEXT NOT NULL,
    indexed_at INTEGER NOT NULL,
    PRIMARY KEY (did, collection, rkey)
  ) WITHOUT ROWID;

  -- computer.sims.log.watch, one row per play.
  CREATE TABLE watches (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    tmdb_id TEXT NOT NULL,
    media_type TEXT NOT NULL,
    season INTEGER,
    episode INTEGER,
    watched_at TEXT NOT NULL,
    watched_ms INTEGER NOT NULL,
    rewatch INTEGER NOT NULL,
    tags TEXT NOT NULL,
    note TEXT,
    has_note INTEGER NOT NULL,
    subject_uri TEXT,
    created_at TEXT,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX watches_by_time ON watches (did, watched_ms DESC, rkey DESC);
  CREATE INDEX watches_by_show ON watches (did, tmdb_id, watched_ms);
  CREATE INDEX watches_by_episode ON watches (did, tmdb_id, season, episode, watched_ms);
  CREATE INDEX watches_with_note ON watches (did, tmdb_id) WHERE has_note = 1;

  CREATE TABLE watch_tags (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    tag TEXT NOT NULL,
    PRIMARY KEY (did, rkey, tag)
  ) WITHOUT ROWID;
  CREATE INDEX watch_tags_by_tag ON watch_tags (did, tag);

  -- social.popfeed.feed.listItem + computer.sims.log.watchlistItem.
  CREATE TABLE list_items (
    did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    kind TEXT NOT NULL,
    list_type TEXT NOT NULL,
    list_uri TEXT,
    creative_work_type TEXT NOT NULL,
    tmdb_id TEXT NOT NULL,
    imdb_id TEXT,
    title TEXT,
    poster_url TEXT,
    release_date TEXT,
    added_at TEXT NOT NULL,
    added_ms INTEGER NOT NULL,
    episode_count INTEGER NOT NULL,
    PRIMARY KEY (did, collection, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX list_items_by_list ON list_items (did, list_type, added_ms DESC);
  CREATE INDEX list_items_by_show ON list_items (did, tmdb_id);

  -- listItem.watchedEpisodes, one row per (season, episode).
  CREATE TABLE list_item_episodes (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    season INTEGER NOT NULL,
    episode INTEGER NOT NULL,
    episode_tmdb_id TEXT,
    PRIMARY KEY (did, rkey, season, episode)
  ) WITHOUT ROWID;

  CREATE TABLE lists (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    list_type TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;
  CREATE INDEX lists_by_type ON lists (did, list_type);

  -- Pages read by a running backfill, swapped in atomically at its end.
  CREATE TABLE backfill_stage (
    did TEXT NOT NULL,
    collection TEXT NOT NULL,
    rkey TEXT NOT NULL,
    cid TEXT NOT NULL,
    source TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (did, collection, rkey)
  ) WITHOUT ROWID;

  -- Small key/value state (the Jetstream cursor).
  CREATE TABLE ingest_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 2: one-time per-account data migrations (the 2026-12-01 lexicon rename).
  `
  CREATE TABLE account_migrations (
    did TEXT NOT NULL,
    name TEXT NOT NULL,
    completed_at INTEGER NOT NULL,
    detail TEXT,
    PRIMARY KEY (did, name)
  ) WITHOUT ROWID;
  `,
  // 3: watches.watched_precision — at.stim.tv.log#watchedAtPrecision
  // (2026-12-06; "year" / "month" / "day", NULL = exact or undated). Filled
  // here from the stored raw records (derive.ts's rule), so no re-index.
  `
  ALTER TABLE watches ADD COLUMN watched_precision TEXT;
  UPDATE watches SET watched_precision = (
    SELECT CASE WHEN json_extract(r.json, '$.watchedAtPrecision') IN ('year', 'month', 'day')
      THEN json_extract(r.json, '$.watchedAtPrecision') END
    FROM records r
    WHERE r.did = watches.did AND r.collection = '${WATCH}' AND r.rkey = watches.rkey
  )
  WHERE watched_ms != 0;
  `,
  // 4: private notes (at.stim.tv.note in the owner's diary space), kept apart
  // from watches.note on purpose: only privateNotes()/privateNoteSync() read
  // them, for the signed-in owner's own pages (src/lib/privateNotesIndex.ts).
  // No reader that could answer for another viewer touches this table, and
  // backfill/commitStage/purgeRenamed never do either.
  `
  CREATE TABLE private_notes (
    did TEXT NOT NULL,
    rkey TEXT NOT NULL,
    text TEXT NOT NULL,
    indexed_at INTEGER NOT NULL,
    PRIMARY KEY (did, rkey)
  ) WITHOUT ROWID;

  -- When the account's private notes were last read in full, and from which
  -- space (a different space means the rows are not this space's).
  CREATE TABLE private_note_sync (
    did TEXT PRIMARY KEY,
    space TEXT NOT NULL,
    synced_at INTEGER NOT NULL
  ) WITHOUT ROWID;
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

// ---------------------------------------------------------------------------

type SqliteModule = typeof import("node:sqlite");

function loadSqlite(): SqliteModule {
  const mod = process.getBuiltinModule?.("node:sqlite") as SqliteModule | undefined;
  if (!mod?.DatabaseSync) {
    throw new Error(`node:sqlite is not available in Node ${process.version}`);
  }
  return mod;
}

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

export type Store = ReturnType<typeof openStore>;

/**
 * Opens (creating 0600 if needed) and migrates the database at `file`.
 * Throws on any failure; the caller decides to run without an appview.
 */
export function openStore(file: string) {
  const { DatabaseSync } = loadSqlite();
  if (file !== ":memory:") {
    // Create the file ourselves so it is 0600 from the first byte; SQLite
    // creates the -wal/-shm files with the database file's permissions.
    const fd = fs.openSync(file, "a", 0o600);
    fs.closeSync(fd);
    fs.chmodSync(file, 0o600);
  }
  const db: DatabaseSync = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  // The app is the only writer, on one connection, so a lock can only come
  // from outside (e.g. a sqlite3 shell). Calls are synchronous and block the
  // event loop while they wait: give up fast and let the caller log it.
  db.exec("PRAGMA busy_timeout = 250");
  db.exec("PRAGMA foreign_keys = OFF");
  migrate(db);
  return makeStore(db, file);
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

function migrate(db: DatabaseSync): void {
  let v = userVersion(db);
  if (v > MIGRATIONS.length) {
    throw new Error(`appview schema v${v} is newer than this build (v${MIGRATIONS.length})`);
  }
  while (v < MIGRATIONS.length) {
    db.exec("BEGIN IMMEDIATE");
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
    v++;
  }
}

function makeStore(db: DatabaseSync, file: string) {
  const cache = new Map<string, StatementSync>();
  const q = (sql: string): StatementSync => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };

  let depth = 0;
  function tx<T>(fn: () => T): T {
    if (depth > 0) return fn();
    const started = performance.now();
    db.exec("BEGIN IMMEDIATE");
    depth++;
    try {
      const out = fn();
      db.exec("COMMIT");
      count("appview.writeTx");
      return out;
    } catch (err) {
      db.exec("ROLLBACK");
      count("appview.writeTxFailed");
      throw err;
    } finally {
      depth--;
      addMsSince("appview.writeTxMs", started);
    }
  }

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
         added_at, added_ms, episode_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    value: unknown,
  ): ApplyResult {
    const prev = q(
      "SELECT cid, source FROM records WHERE did = ? AND collection = ? AND rkey = ?",
    ).get(did, collection, rkey) as { cid: string; source: string } | undefined;
    if (prev && prev.cid === cid && prev.source === source) return "unchanged";
    q(
      `INSERT INTO records (did, collection, rkey, cid, source, json, indexed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (did, collection, rkey) DO UPDATE SET
         cid = excluded.cid, source = excluded.source, json = excluded.json,
         indexed_at = excluded.indexed_at`,
    ).run(did, collection, rkey, cid, source, json, Date.now());
    deleteDerived(did, collection, rkey);
    insertDerived(did, collection, rkey, value);
    return prev ? "updated" : "inserted";
  }

  function deleteRecordRaw(did: string, collection: string, rkey: string): boolean {
    const res = q("DELETE FROM records WHERE did = ? AND collection = ? AND rkey = ?").run(
      did,
      collection,
      rkey,
    );
    deleteDerived(did, collection, rkey);
    return Number(res.changes) > 0;
  }

  return {
    file,

    schemaVersion(): number {
      return userVersion(db);
    },

    sqliteVersion(): string {
      return (db.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v;
    },

    close(): void {
      db.close();
    },

    // --- accounts ----------------------------------------------------------

    upsertAccount(a: {
      did: string;
      handle: string | null;
      pds: string | null;
      routing: RoutingKind;
      diarySpace: string | null;
      watchlistSpace: string | null;
    }): void {
      q(
        `INSERT INTO accounts (did, handle, pds, routing, diary_space, watchlist_space, added_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (did) DO UPDATE SET
           handle = COALESCE(excluded.handle, accounts.handle),
           pds = COALESCE(excluded.pds, accounts.pds),
           routing = excluded.routing,
           diary_space = excluded.diary_space,
           watchlist_space = excluded.watchlist_space`,
      ).run(a.did, a.handle, a.pds, a.routing, a.diarySpace, a.watchlistSpace, Date.now());
    },

    getAccount(did: string): AccountRow | null {
      const r = q("SELECT * FROM accounts WHERE did = ?").get(did) as
        | Record<string, unknown>
        | undefined;
      return r ? toAccount(r) : null;
    },

    listAccounts(): AccountRow[] {
      return (q("SELECT * FROM accounts ORDER BY did").all() as Record<string, unknown>[]).map(
        toAccount,
      );
    },

    countAccounts(): number {
      return (q("SELECT COUNT(*) AS n FROM accounts").get() as { n: number }).n;
    },

    /** Row counts of the main tables, for the resource metrics (src/lib/metrics). */
    tableCounts(): Record<"accounts" | "records" | "watches" | "listItems" | "lists" | "privateNotes", number> {
      const n = (sql: string) => (q(sql).get() as { n: number }).n;
      return {
        accounts: n("SELECT COUNT(*) AS n FROM accounts"),
        records: n("SELECT COUNT(*) AS n FROM records"),
        watches: n("SELECT COUNT(*) AS n FROM watches"),
        listItems: n("SELECT COUNT(*) AS n FROM list_items"),
        lists: n("SELECT COUNT(*) AS n FROM lists"),
        privateNotes: n("SELECT COUNT(*) AS n FROM private_notes"),
      };
    },

    markBackfillStarted(did: string, at: number): void {
      q(
        `UPDATE accounts SET backfill_state = 'running', backfill_started_at = ?,
           backfill_error = NULL WHERE did = ?`,
      ).run(at, did);
    },

    markBackfillFailed(did: string, error: string): void {
      // Keep a previous completion: the index is still as good as it was.
      q(
        `UPDATE accounts SET backfill_state =
           CASE WHEN backfill_completed_at IS NULL THEN 'failed' ELSE 'complete' END,
           backfill_error = ? WHERE did = ?`,
      ).run(error, did);
    },

    // --- live writes (Jetstream, write-through) ----------------------------

    applyUpsert(
      did: string,
      collection: string,
      rkey: string,
      cid: string,
      source: Source,
      value: unknown,
    ): ApplyResult {
      return tx(() => upsertRecordRaw(did, collection, rkey, cid, source, toJson(value), value));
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
      });
    },

    /**
     * Replaces the account's rows for `collections` with what was staged, in
     * one transaction: staged records are upserted (re-derived only when the
     * cid changed), indexed records that weren't staged are deleted. Keys in
     * `skip` (touched by a live write while the backfill ran) are left as
     * the live write put them.
     */
    commitStage(
      did: string,
      collections: string[],
      skip: Set<string>,
      stats: { pages: number; ms: number; at: number },
    ): { inserted: number; updated: number; unchanged: number; deleted: number } {
      return tx(() => {
        const out = { inserted: 0, updated: 0, unchanged: 0, deleted: 0 };
        const staged = q(
          "SELECT collection, rkey, cid, source, json FROM backfill_stage WHERE did = ?",
        ).all(did) as { collection: string; rkey: string; cid: string; source: Source; json: string }[];
        const keep = new Set<string>();
        for (const r of staged) {
          const key = `${r.collection}/${r.rkey}`;
          keep.add(key);
          if (skip.has(key)) continue;
          const res = upsertRecordRaw(did, r.collection, r.rkey, r.cid, r.source, r.json, JSON.parse(r.json));
          out[res === "skipped" ? "unchanged" : res]++;
        }
        for (const c of collections) {
          const existing = q("SELECT rkey FROM records WHERE did = ? AND collection = ?").all(
            did,
            c,
          ) as { rkey: string }[];
          for (const { rkey } of existing) {
            const key = `${c}/${rkey}`;
            if (keep.has(key) || skip.has(key)) continue;
            deleteRecordRaw(did, c, rkey);
            out.deleted++;
          }
        }
        q("DELETE FROM backfill_stage WHERE did = ?").run(did);
        q(
          `UPDATE accounts SET backfill_state = 'complete', backfill_completed_at = ?,
             last_reconcile_at = ?, backfill_error = NULL, backfill_pages = ?, backfill_ms = ?
           WHERE did = ?`,
        ).run(stats.at, stats.at, stats.pages, stats.ms, did);
        return out;
      });
    },

    // --- one-time account migrations ---------------------------------------

    migrationCompletedAt(did: string, name: string): number | null {
      const r = q("SELECT completed_at FROM account_migrations WHERE did = ? AND name = ?").get(
        did,
        name,
      ) as { completed_at: number } | undefined;
      return r?.completed_at ?? null;
    },

    markMigrationDone(did: string, name: string, at: number, detail: string | null): void {
      q(
        `INSERT INTO account_migrations (did, name, completed_at, detail) VALUES (?, ?, ?, ?)
         ON CONFLICT (did, name) DO UPDATE SET
           completed_at = excluded.completed_at, detail = excluded.detail`,
      ).run(did, name, at, detail);
    },

    /**
     * Drops the account's indexed rows for collections that were renamed
     * (old name -> new name). Derived rows are shared by rkey with the new
     * name's, so they are only removed when the new collection doesn't hold
     * that rkey. Returns the number of raw records removed.
     */
    purgeRenamed(did: string, renames: Record<string, string>): number {
      return tx(() => {
        let n = 0;
        for (const [oldName, newName] of Object.entries(renames)) {
          const rows = q("SELECT rkey FROM records WHERE did = ? AND collection = ?").all(
            did,
            oldName,
          ) as { rkey: string }[];
          for (const { rkey } of rows) {
            q("DELETE FROM records WHERE did = ? AND collection = ? AND rkey = ?").run(
              did,
              oldName,
              rkey,
            );
            n++;
            const kept = q("SELECT 1 FROM records WHERE did = ? AND collection = ? AND rkey = ?").get(
              did,
              newName,
              rkey,
            );
            if (!kept) deleteDerived(did, newName, rkey);
          }
          // list_items rows carry the collection name itself.
          q("DELETE FROM list_items WHERE did = ? AND collection = ?").run(did, oldName);
        }
        return n;
      });
    },

    // --- ingest state ------------------------------------------------------

    getState(key: string): string | null {
      const r = q("SELECT value FROM ingest_state WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return r?.value ?? null;
    },

    setState(key: string, value: string): void {
      q(
        `INSERT INTO ingest_state (key, value) VALUES (?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      ).run(key, value);
    },

    // --- private notes (owner-only; see migration 3) -----------------------

    /** The account's private notes by rkey. Owner's own pages only. */
    privateNotes(did: string): Map<string, string> {
      const rows = q("SELECT rkey, text FROM private_notes WHERE did = ?").all(did) as {
        rkey: string;
        text: string;
      }[];
      return new Map(rows.map((r) => [r.rkey, r.text]));
    },

    /** When the notes were last read in full from `space`, or null. */
    privateNoteSyncedAt(did: string, space: string): number | null {
      const r = q("SELECT space, synced_at FROM private_note_sync WHERE did = ?").get(did) as
        | { space: string; synced_at: number }
        | undefined;
      return r && r.space === space ? r.synced_at : null;
    },

    /**
     * Replaces the account's private notes with a full read of `space`,
     * except rkeys in `skip` (written by the app while the read ran).
     */
    replacePrivateNotes(
      did: string,
      space: string,
      notes: ReadonlyMap<string, string>,
      skip: ReadonlySet<string>,
      at: number,
    ): void {
      tx(() => {
        const existing = q("SELECT rkey FROM private_notes WHERE did = ?").all(did) as {
          rkey: string;
        }[];
        for (const { rkey } of existing) {
          if (!notes.has(rkey) && !skip.has(rkey)) {
            q("DELETE FROM private_notes WHERE did = ? AND rkey = ?").run(did, rkey);
          }
        }
        const put = q(
          `INSERT INTO private_notes (did, rkey, text, indexed_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (did, rkey) DO UPDATE SET text = excluded.text, indexed_at = excluded.indexed_at`,
        );
        for (const [rkey, text] of notes) if (!skip.has(rkey)) put.run(did, rkey, text, at);
        q(
          `INSERT INTO private_note_sync (did, space, synced_at) VALUES (?, ?, ?)
           ON CONFLICT (did) DO UPDATE SET space = excluded.space, synced_at = excluded.synced_at`,
        ).run(did, space, at);
      });
    },

    /** Write-through for one private note (null text = deleted). */
    setPrivateNote(did: string, rkey: string, text: string | null, at: number): void {
      if (text === null) {
        q("DELETE FROM private_notes WHERE did = ? AND rkey = ?").run(did, rkey);
      } else {
        q(
          `INSERT INTO private_notes (did, rkey, text, indexed_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (did, rkey) DO UPDATE SET text = excluded.text, indexed_at = excluded.indexed_at`,
        ).run(did, rkey, text, at);
      }
    },

    // --- diagnostics -------------------------------------------------------

    recordCounts(did: string): Record<string, number> {
      const rows = q(
        "SELECT collection, COUNT(*) AS n FROM records WHERE did = ? GROUP BY collection",
      ).all(did) as { collection: string; n: number }[];
      return Object.fromEntries(rows.map((r) => [r.collection, r.n]));
    },

    derivedCounts(did: string): { watches: number; tvEpisodeWatches: number; notes: number; listItems: number; lists: number } {
      const one = (sql: string) => (q(sql).get(did) as { n: number }).n;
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

    fileBytes(): number {
      let n = 0;
      for (const f of [file, `${file}-wal`]) {
        try {
          n += fs.statSync(f).size;
        } catch {
          // absent
        }
      }
      return n;
    },

    // --- read API (not yet used by pages) ----------------------------------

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
      ) as Record<string, unknown>[];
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
        ).all(did, String(tmdbId)) as Record<string, unknown>[]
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

    /**
     * The home Watching grid's ranking input: each TV show's newest DATED
     * watch at or after `sinceMs`, newest first, ties by id. Undated watches
     * (watched_ms 0) never qualify, nor do coarse ones (a record whose
     * watched_precision is "month" or "year"; an unknown value is NULL there,
     * i.e. exact, as watchDate.ts reads it). A range scan of watches_by_time over the window, so
     * the cost follows recent activity, not the size of the history.
     */
    /**
     * Every TV show the account has logged (any watch, dated or not) or has
     * on any list, as tmdbIds — what the home's Discover row leaves out. Two
     * index-only scans (watches_by_show, list_items_by_show).
     */
    /**
     * For the home's empty Next up line: whether the account has any TV log,
     * and any TV show on its watchlist (the Popfeed TV Watchlist, or its own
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

    lastDatedTvWatchesSince(did: string, sinceMs: number): { tmdbId: string; lastMs: number }[] {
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
        ) as Record<string, unknown>[]
      ).map(toWatch);
    },

    /** The account's list entries for one work, across every list. */
    listItemsForShow(did: string, tmdbId: number | string): ListItemWithEpisodes[] {
      const rows = q(
        "SELECT * FROM list_items WHERE did = ? AND tmdb_id = ? ORDER BY added_ms DESC, rkey",
      ).all(did, String(tmdbId)) as Record<string, unknown>[];
      return rows.map((r) => withEpisodes(r));
    },

    /**
     * Entries on one list type (e.g. "tv_show_watchlist",
     * "currently_watching_tv_shows", "shared_watchlist"), newest first.
     */
    listItemsByType(did: string, listType: string): ListItemWithEpisodes[] {
      const rows = q(
        "SELECT * FROM list_items WHERE did = ? AND list_type = ? ORDER BY added_ms DESC, rkey",
      ).all(did, listType) as Record<string, unknown>[];
      return rows.map((r) => withEpisodes(r));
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
    watchRecordsPage(did: string, opts: { limit: number; cursor?: string | null }): {
      records: RawRecord[];
      cursor: string | null;
    } {
      const limit = Math.min(Math.max(Math.trunc(opts.limit) || 1, 1), 500);
      const c = decodeCursor(opts.cursor);
      const cols = `w.rkey AS rkey, w.watched_ms AS watched_ms, r.cid AS cid, r.json AS json
        FROM watches w JOIN records r
          ON r.did = w.did AND r.collection = '${WATCH}' AND r.rkey = w.rkey`;
      const rows = (
        c
          ? q(
              `SELECT ${cols} WHERE w.did = ? AND w.media_type = 'tv' AND (w.watched_ms, w.rkey) < (?, ?)
               ORDER BY w.watched_ms DESC, w.rkey DESC LIMIT ?`,
            ).all(did, c.ms, c.rkey, limit + 1)
          : q(
              `SELECT ${cols} WHERE w.did = ? AND w.media_type = 'tv'
               ORDER BY w.watched_ms DESC, w.rkey DESC LIMIT ?`,
            ).all(did, limit + 1)
      ) as { rkey: string; watched_ms: number; cid: string; json: string }[];
      const page = rows.slice(0, limit);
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
        ).all(did, limit) as { rkey: string; cid: string; json: string }[]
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

    /**
     * Popfeed listItem records (social.popfeed.feed.listItem only, never the
     * shared watchlist's), by list type and/or work id, newest rkey first —
     * the order a listRecords scan meets them in.
     */
    listItemRecords(did: string, by: { listType?: string; tmdbId?: number | string }): RawRecord[] {
      const args: (string | number)[] = [did];
      let where = `li.did = ? AND li.collection = '${LIST_ITEM}'`;
      if (by.listType !== undefined) {
        where += " AND li.list_type = ?";
        args.push(by.listType);
      }
      if (by.tmdbId !== undefined) {
        where += " AND li.tmdb_id = ?";
        args.push(String(by.tmdbId));
      }
      return (
        q(
          `SELECT li.rkey AS rkey, r.cid AS cid, r.json AS json
           FROM list_items li CROSS JOIN records r
             ON r.did = li.did AND r.collection = li.collection AND r.rkey = li.rkey
           WHERE ${where}`,
        ).all(...args) as { rkey: string; cid: string; json: string }[]
      )
        .sort(byRkeyDesc)
        .map(toRaw);
    },

    /** The account's Popfeed list containers as raw values, newest rkey first. */
    listRecordsRaw(did: string): RawRecord[] {
      return (
        q(
          `SELECT rkey, cid, json FROM records WHERE did = ? AND collection = '${LIST}'
           ORDER BY rkey DESC`,
        ).all(did) as { rkey: string; cid: string; json: string }[]
      ).map(toRaw);
    },

    /**
     * The /history Shows view's ordering, as a keyset page: every show with a
     * TV episode watch (positive numeric tmdbId), by its newest dated watch
     * (undated shows last), ties by numeric id. `after` is the last show of
     * the previous page. Returns up to `limit` rows.
     */
    showsByLastEpisodeWatch(
      did: string,
      opts: { limit: number; after?: { lastMs: number | null; tmdbId: number } | null },
    ): {
      tmdbId: number;
      lastMs: number | null;
      lastAt: string;
      lastPrecision: WatchRow["watchedAtPrecision"];
    }[] {
      const base = `SELECT tmdb_id, MAX(NULLIF(watched_ms, 0)) AS last_ms, watched_at AS last_at,
          watched_precision AS last_precision
        FROM watches
        WHERE did = ? AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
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
        FROM watches
        WHERE did = ? AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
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
           FROM watches
           WHERE did = ? AND tmdb_id IN (SELECT value FROM json_each(?))
             AND media_type = 'tv' AND season IS NOT NULL AND episode IS NOT NULL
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

    /**
     * TV episode watches in true watched order (newest first), lightweight
     * columns only, read lazily: the caller stops when it has enough.
     */
    *episodeWatchesByTime(did: string): Generator<{
      tmdbId: string;
      season: number;
      episode: number;
      watchedAt: string;
      watchedAtPrecision: WatchRow["watchedAtPrecision"];
    }> {
      const it = q(
        `SELECT tmdb_id, season, episode, watched_at, watched_precision FROM watches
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

    /** EXPLAIN QUERY PLAN for a statement (diagnostics/checks only). */
    explain(sql: string, ...args: (string | number | null)[]): string[] {
      return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as { detail: string }[]).map(
        (r) => r.detail,
      );
    },

    /** The account's Popfeed list containers. */
    lists(did: string): { rkey: string; listType: string; name: string; createdAt: string | null }[] {
      return (
        q("SELECT rkey, list_type, name, created_at FROM lists WHERE did = ? ORDER BY list_type, rkey").all(
          did,
        ) as { rkey: string; list_type: string; name: string; created_at: string | null }[]
      ).map((r) => ({ rkey: r.rkey, listType: r.list_type, name: r.name, createdAt: r.created_at }));
    },
  };

  function withEpisodes(r: Record<string, unknown>): ListItemWithEpisodes {
    const item = toListItem(r);
    const episodes =
      r.collection === LIST_ITEM && item.episodeCount > 0
        ? (
            q(
              `SELECT season, episode, episode_tmdb_id FROM list_item_episodes
               WHERE did = ? AND rkey = ? ORDER BY season, episode`,
            ).all(r.did as string, item.rkey) as { season: number; episode: number; episode_tmdb_id: string | null }[]
          ).map((e) => ({ season: e.season, episode: e.episode, tmdbId: e.episode_tmdb_id }))
        : [];
    return { ...item, episodes };
  }
}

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

export interface ListItemWithEpisodes {
  collection: string;
  rkey: string;
  kind: string;
  listType: string;
  listUri: string | null;
  creativeWorkType: string;
  tmdbId: string;
  imdbId: string | null;
  title: string | null;
  posterUrl: string | null;
  releaseDate: string | null;
  addedAt: string;
  episodeCount: number;
  episodes: { season: number; episode: number; tmdbId: string | null }[];
}

export interface RawRecord {
  rkey: string;
  cid: string;
  value: Record<string, unknown>;
}

// Sorted in JS rather than ORDER BY rkey: with it SQLite walks the account's
// whole primary key instead of the narrow secondary index (CROSS JOIN pins
// the indexed side as the outer loop). Byte order, like the PDS's.
function byRkeyDesc(a: { rkey: string }, b: { rkey: string }): number {
  return a.rkey < b.rkey ? 1 : a.rkey > b.rkey ? -1 : 0;
}

function toRaw(r: { rkey: string; cid: string; json: string }): RawRecord {
  return { rkey: r.rkey, cid: r.cid, value: JSON.parse(r.json) as Record<string, unknown> };
}

function decodeCursor(c: string | null | undefined): { ms: number; rkey: string } | null {
  if (!c) return null;
  const i = c.indexOf(":");
  if (i <= 0) return null;
  const ms = Number(c.slice(0, i));
  const rkey = c.slice(i + 1);
  return Number.isFinite(ms) && rkey ? { ms, rkey } : null;
}

function precisionOf(v: unknown): WatchRow["watchedAtPrecision"] {
  return v === "year" || v === "month" || v === "day" ? v : null;
}

function toWatch(r: Record<string, unknown>): WatchRow {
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

function toListItem(r: Record<string, unknown>): Omit<ListItemWithEpisodes, "episodes"> {
  return {
    collection: r.collection as string,
    rkey: r.rkey as string,
    kind: r.kind as string,
    listType: r.list_type as string,
    listUri: (r.list_uri as string | null) ?? null,
    creativeWorkType: r.creative_work_type as string,
    tmdbId: r.tmdb_id as string,
    imdbId: (r.imdb_id as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    posterUrl: (r.poster_url as string | null) ?? null,
    releaseDate: (r.release_date as string | null) ?? null,
    addedAt: r.added_at as string,
    episodeCount: r.episode_count as number,
  };
}

function toAccount(r: Record<string, unknown>): AccountRow {
  return {
    did: r.did as string,
    handle: (r.handle as string | null) ?? null,
    pds: (r.pds as string | null) ?? null,
    routing: r.routing === "space" ? "space" : "public",
    diarySpace: (r.diary_space as string | null) ?? null,
    watchlistSpace: (r.watchlist_space as string | null) ?? null,
    addedAt: r.added_at as number,
    backfillState: r.backfill_state as BackfillState,
    backfillStartedAt: (r.backfill_started_at as number | null) ?? null,
    backfillCompletedAt: (r.backfill_completed_at as number | null) ?? null,
    backfillError: (r.backfill_error as string | null) ?? null,
    backfillPages: (r.backfill_pages as number | null) ?? null,
    backfillMs: (r.backfill_ms as number | null) ?? null,
    lastReconcileAt: (r.last_reconcile_at as number | null) ?? null,
  };
}
