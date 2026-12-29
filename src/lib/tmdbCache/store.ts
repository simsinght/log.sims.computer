/**
 * The TMDB response cache's ONE SQL module: a disposable SQLite file of TMDB
 * API responses (`tmdb-cache.sqlite` under TVLOG_DATA_DIR), kept apart from
 * appview.sqlite because it holds no user data and can be deleted at any time.
 * Every statement lives here behind a typed function; ./cache.ts owns the
 * policy (keys, TTLs, eviction limits).
 *
 * Same conventions as src/lib/appview/store.ts: Node's built-in `node:sqlite`
 * loaded through process.getBuiltinModule, a 0600 file (its WAL/SHM inherit
 * that), WAL, a short busy timeout, a `user_version` migration ladder.
 * Synchronous: every call is one short statement.
 *
 * Bodies are gzipped JSON (a show's aggregate_credits is ~0.5 MB raw, ~10x
 * smaller compressed). Only relative imports, erasable TS syntax, so
 * scripts/tmdb-cache-check.ts can load it under Node's native strip-types.
 */
import fs from "node:fs";
import zlib from "node:zlib";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { createCheckpointer, type Checkpointer } from "../sqliteCheckpointer.ts";
import { peak, type PeakName } from "../metrics/counters.ts";

// ---------------------------------------------------------------------------
// Schema (user_version ladder). Append a step; never edit a shipped one.

const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE responses (
    key TEXT NOT NULL UNIQUE,      -- normalized path + sorted query, no credentials
    body BLOB NOT NULL,            -- gzip(JSON)
    bytes INTEGER NOT NULL,        -- length(body)
    fetched_at INTEGER NOT NULL,   -- ms epoch of the TMDB response
    last_used_at INTEGER NOT NULL  -- ms epoch of the last write or disk hit (LRU)
  );
  CREATE INDEX responses_by_fetched ON responses (fetched_at);
  CREATE INDEX responses_by_used ON responses (last_used_at);
  `,
];

export const TMDB_CACHE_SCHEMA_VERSION = MIGRATIONS.length;

type SqliteModule = typeof import("node:sqlite");

function loadSqlite(): SqliteModule {
  const mod = process.getBuiltinModule?.("node:sqlite") as SqliteModule | undefined;
  if (!mod?.DatabaseSync) {
    throw new Error(`node:sqlite is not available in Node ${process.version}`);
  }
  return mod;
}

export interface CachedRow {
  json: string;
  fetchedAt: number;
}

export interface CacheStore {
  get(key: string): CachedRow | null;
  put(key: string, json: string, fetchedAt: number): void;
  touch(key: string, at: number): void;
  totals(): { rows: number; bytes: number };
  // Rows fetched before `cutoff`; with `like`, only keys matching it (SQL
  // LIKE), and with `notLike`, none matching any of those.
  pruneFetchedBefore(cutoff: number, opts?: { like?: string; notLike?: readonly string[] }): number;
  evictLru(maxRows: number, maxBytes: number): number;
  schemaVersion(): number;
  close(): void;
}

/**
 * Opens (creating 0600 if needed) and migrates the cache file. Throws on any
 * failure — including a file that isn't a database — and the caller runs
 * without the disk tier.
 */
export function openCacheStore(file: string, opts: { checkpointPeak?: PeakName; writePeak?: PeakName } = {}): CacheStore {
  const { DatabaseSync } = loadSqlite();
  if (file !== ":memory:") {
    const fd = fs.openSync(file, "a", 0o600);
    fs.closeSync(fd);
    fs.chmodSync(file, 0o600);
  }
  const db: DatabaseSync = new DatabaseSync(file);
  try {
    // Before any table exists, so the file can give space back after an
    // eviction (incremental_vacuum below). A no-op on an existing file.
    db.exec("PRAGMA auto_vacuum = INCREMENTAL");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    // One connection, one writer; a lock can only come from outside. Calls
    // block the event loop while they wait, so give up fast (the caller
    // treats it as a miss and goes to TMDB).
    db.exec("PRAGMA busy_timeout = 250");
    migrate(db);
    // Reads the whole schema: a corrupted file fails here, at open.
    db.prepare("SELECT count(*) AS n FROM responses").get();
    db.exec("PRAGMA journal_size_limit = 8388608");
  } catch (err) {
    try {
      db.close();
    } catch {
      // ignore
    }
    throw err;
  }
  // WAL checkpoints in a worker thread, not inside a write on this one
  // (../sqliteCheckpointer.ts). The TMDB cache and the show-links cache share
  // this module; `opts` names the metrics' peaks (the TMDB cache's only).
  const ckpt = file === ":memory:" ? null : createCheckpointer(db, file, { peakName: opts.checkpointPeak, warmBytes: 64 * 1024 * 1024 });
  return makeStore(db, ckpt, opts.writePeak);
}

/**
 * openCacheStore, but a file that won't open (corrupted, or written by a newer
 * build) is deleted and created afresh — it is only a cache. Throws when even
 * a fresh file can't be opened; `recreated` says whether the old one was dropped.
 */
export function openOrRecreateCacheStore(
  file: string,
  opts: { checkpointPeak?: PeakName; writePeak?: PeakName } = {},
): { store: CacheStore; recreated: boolean } {
  try {
    return { store: openCacheStore(file, opts), recreated: false };
  } catch {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
    return { store: openCacheStore(file, opts), recreated: true };
  }
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

function migrate(db: DatabaseSync): void {
  let v = userVersion(db);
  if (v > MIGRATIONS.length) {
    throw new Error(`tmdb cache schema v${v} is newer than this build (v${MIGRATIONS.length})`);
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

function makeStore(db: DatabaseSync, ckpt: Checkpointer | null = null, writePeak?: PeakName): CacheStore {
  // After every write: the worker's checkpoint, and the write's time.
  const wrote = (started: number) => {
    if (writePeak) peak(writePeak, performance.now() - started);
    ckpt?.noteCommit();
  };
  const stmts = new Map<string, StatementSync>();
  const q = (sql: string): StatementSync => {
    let s = stmts.get(sql);
    if (!s) {
      s = db.prepare(sql);
      stmts.set(sql, s);
    }
    return s;
  };

  return {
    get(key) {
      const row = q("SELECT body, fetched_at FROM responses WHERE key = ?").get(key) as
        | { body: Uint8Array; fetched_at: number }
        | undefined;
      if (!row) return null;
      return {
        json: zlib.gunzipSync(row.body).toString("utf8"),
        fetchedAt: Number(row.fetched_at),
      };
    },

    put(key, json, fetchedAt) {
      const body = zlib.gzipSync(Buffer.from(json, "utf8"));
      const t = performance.now();
      q(
        `INSERT INTO responses (key, body, bytes, fetched_at, last_used_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET body = excluded.body, bytes = excluded.bytes,
           fetched_at = excluded.fetched_at, last_used_at = excluded.last_used_at`,
      ).run(key, body, body.byteLength, fetchedAt, fetchedAt);
      wrote(t);
    },

    touch(key, at) {
      const t = performance.now();
      q("UPDATE responses SET last_used_at = ? WHERE key = ?").run(at, key);
      wrote(t);
    },

    totals() {
      const row = q("SELECT count(*) AS rows, coalesce(sum(bytes), 0) AS bytes FROM responses").get() as {
        rows: number;
        bytes: number;
      };
      return { rows: Number(row.rows), bytes: Number(row.bytes) };
    },

    pruneFetchedBefore(cutoff, opts) {
      const like = opts?.like;
      const notLike = opts?.notLike ?? [];
      const sql =
        "DELETE FROM responses WHERE fetched_at < ?" +
        (like ? " AND key LIKE ?" : "") +
        notLike.map(() => " AND key NOT LIKE ?").join("");
      const r = db.prepare(sql).run(cutoff, ...(like ? [like] : []), ...notLike);
      if (Number(r.changes) > 0) db.exec("PRAGMA incremental_vacuum");
      ckpt?.noteCommit();
      return Number(r.changes);
    },

    // Drops least-recently-used rows until both limits hold.
    evictLru(maxRows, maxBytes) {
      const { rows, bytes } = this.totals();
      if (rows <= maxRows && bytes <= maxBytes) return 0;
      let removed = 0;
      let needRows = Math.max(0, rows - maxRows);
      let needBytes = Math.max(0, bytes - maxBytes);
      const victims = q("SELECT key, bytes FROM responses ORDER BY last_used_at ASC").iterate() as Iterable<{
        key: string;
        bytes: number;
      }>;
      const keys: string[] = [];
      for (const v of victims) {
        if (needRows <= 0 && needBytes <= 0) break;
        keys.push(v.key);
        needRows--;
        needBytes -= Number(v.bytes);
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        const del = q("DELETE FROM responses WHERE key = ?");
        for (const k of keys) removed += Number(del.run(k).changes);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      if (removed > 0) db.exec("PRAGMA incremental_vacuum");
      ckpt?.noteCommit();
      return removed;
    },

    schemaVersion() {
      return userVersion(db);
    },

    close() {
      ckpt?.close();
      db.close();
    },
  };
}
