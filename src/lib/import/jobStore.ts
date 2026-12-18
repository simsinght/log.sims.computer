/**
 * Durable import jobs: the ONE SQL module for `import-jobs.sqlite` under
 * TVLOG_DATA_DIR. A confirmed import is written here before its first write
 * and deleted when it finishes (or fails for good), so a restart or a deploy
 * picks it up again (./resume.ts) instead of dropping it.
 *
 * What a row holds, and nothing else: the account's DID, the tier and scope,
 * where the diary goes, the export NORMALISED to what the import writes
 * (plays: show TMDB id and title, date, season/episode; watchlist and custom
 * list shows; custom list names) gzipped, the first plan's counts (the
 * totals the progress bar shows), the last progress checkpoint (counts and
 * phase only) and a lease. The uploaded file itself is never kept, and the
 * export carries no note text (src/lib/import/parse.ts reads none). The same
 * history is in appview.sqlite once written; this file is as private: 0600 in
 * the 0700 data dir.
 *
 * Correctness does not rest on the checkpoint: a resumed job plans again
 * against what the account holds (src/lib/import/importer.ts computePlan), so
 * a write that landed just before a kill is found and skipped. The
 * checkpoint only feeds the progress shown while a job waits to resume.
 *
 * The lease makes a job run in one process at a time, also while an old and a
 * new container overlap during a deploy: a process runs only the jobs it
 * holds, renews them while it runs, and releases them on SIGTERM; another
 * claims a job only when its lease is released or has expired.
 *
 * Conventions as src/lib/tmdbCache/store.ts: node:sqlite through
 * process.getBuiltinModule, 0600, WAL, a `user_version` ladder. Only relative
 * imports, erasable TS (scripts/import-resume-check.ts loads it under
 * strip-types).
 */
import fs from "node:fs";
import zlib from "node:zlib";
import type { DatabaseSync, StatementSync } from "node:sqlite";

// ---------------------------------------------------------------------------
// Schema (user_version ladder). Append a step; never edit a shipped one.

const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE jobs (
    did TEXT PRIMARY KEY,
    state TEXT NOT NULL,            -- 'run' | 'signin' (waits for the account to sign in again)
    tier TEXT NOT NULL,             -- 'friend' | 'guest'
    scope TEXT NOT NULL,            -- 'all' | 'lists' | 'ratings'
    diary TEXT NOT NULL,            -- JSON WriteDestination
    export BLOB NOT NULL,           -- gzip(JSON StoredExport)
    export_bytes INTEGER NOT NULL,  -- length(export)
    counts TEXT NOT NULL,           -- JSON ImportCounts of the first plan (counts only)
    estimate TEXT,                  -- the first plan's duration estimate line
    progress TEXT,                  -- JSON checkpoint: counts and phase only
    started_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,    -- last progress or state change
    resumes INTEGER NOT NULL DEFAULT 0,   -- failed resume attempts
    not_before INTEGER NOT NULL DEFAULT 0, -- retry backoff after a failed resume
    lease_owner TEXT,
    lease_until INTEGER
  );
  `,
];

export const IMPORT_JOBS_SCHEMA_VERSION = MIGRATIONS.length;

type SqliteModule = typeof import("node:sqlite");

function loadSqlite(): SqliteModule {
  const mod = process.getBuiltinModule?.("node:sqlite") as SqliteModule | undefined;
  if (!mod?.DatabaseSync) throw new Error(`node:sqlite is not available in Node ${process.version}`);
  return mod;
}

export type StoredJobState = "run" | "signin";

/** A persisted job without its export (what scans and the status read). */
export interface StoredJobHead {
  did: string;
  state: StoredJobState;
  tier: "friend" | "guest";
  scope: "all" | "lists" | "ratings";
  diary: unknown;
  counts: unknown;
  estimate: string | null;
  progress: unknown;
  startedAt: number;
  updatedAt: number;
  resumes: number;
  notBefore: number;
  leaseOwner: string | null;
  leaseUntil: number | null;
  exportBytes: number;
}

export interface NewStoredJob {
  did: string;
  tier: "friend" | "guest";
  scope: "all" | "lists" | "ratings";
  diary: unknown;
  exportData: unknown;
  counts: unknown;
  estimate: string | null;
  startedAt: number;
}

export interface ImportJobStore {
  /** Writes (replaces) the account's job, leased to `owner`. */
  save(job: NewStoredJob, owner: string, now: number, leaseMs: number): void;
  head(did: string): StoredJobHead | null;
  /** The job's normalised export, or null when there is no job (or it can't be read). */
  exportOf(did: string): unknown;
  /** Every job, without exports. */
  heads(): StoredJobHead[];
  /**
   * Takes the lease when it is free, expired or already `owner`'s. True when
   * `owner` now holds it.
   */
  claim(did: string, owner: string, now: number, leaseMs: number): boolean;
  /** Extends every lease `owner` holds. */
  renew(owner: string, now: number, leaseMs: number): number;
  /**
   * Cuts every lease `owner` holds to end by `until` (SIGTERM: another
   * process may claim the jobs from then on; `until` = now releases them).
   */
  cutLeases(owner: string, until: number): number;
  /** Lets go of one job's lease, optionally not to be retried before `notBefore`. */
  release(did: string, owner: string, notBefore?: number): void;
  checkpoint(did: string, owner: string, progress: unknown, now: number): void;
  setState(did: string, state: StoredJobState, now: number): void;
  bumpResumes(did: string): number;
  remove(did: string): void;
  /** Drops jobs nobody holds that have not moved since `cutoff`. */
  pruneIdleBefore(cutoff: number, now: number): number;
  totals(): { jobs: number; signin: number; bytes: number };
  schemaVersion(): number;
  close(): void;
}

export function openImportJobStore(file: string): ImportJobStore {
  const { DatabaseSync } = loadSqlite();
  if (file !== ":memory:") {
    const fd = fs.openSync(file, "a", 0o600);
    fs.closeSync(fd);
    fs.chmodSync(file, 0o600);
  }
  const db: DatabaseSync = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = FULL");
    // Two processes may share the file during a deploy; every statement is
    // short, so wait a little rather than fail.
    db.exec("PRAGMA busy_timeout = 2000");
    migrate(db);
    db.prepare("SELECT count(*) AS n FROM jobs").get();
  } catch (err) {
    try {
      db.close();
    } catch {
      // ignore
    }
    throw err;
  }
  return makeStore(db);
}

function userVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

function migrate(db: DatabaseSync): void {
  let v = userVersion(db);
  if (v > MIGRATIONS.length) {
    throw new Error(`import jobs schema v${v} is newer than this build (v${MIGRATIONS.length})`);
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

function parse(text: unknown): unknown {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const HEAD_COLS = `did, state, tier, scope, diary, counts, estimate, progress, started_at, updated_at,
  resumes, not_before, lease_owner, lease_until, export_bytes`;

function toHead(r: Record<string, unknown>): StoredJobHead {
  return {
    did: String(r.did),
    state: r.state === "signin" ? "signin" : "run",
    tier: r.tier === "guest" ? "guest" : "friend",
    scope: r.scope === "lists" || r.scope === "ratings" ? r.scope : "all",
    diary: parse(r.diary),
    counts: parse(r.counts),
    estimate: typeof r.estimate === "string" ? r.estimate : null,
    progress: parse(r.progress),
    startedAt: Number(r.started_at),
    updatedAt: Number(r.updated_at),
    resumes: Number(r.resumes),
    notBefore: Number(r.not_before),
    leaseOwner: typeof r.lease_owner === "string" ? r.lease_owner : null,
    leaseUntil: r.lease_until === null || r.lease_until === undefined ? null : Number(r.lease_until),
    exportBytes: Number(r.export_bytes),
  };
}

function makeStore(db: DatabaseSync): ImportJobStore {
  const cache = new Map<string, StatementSync>();
  const q = (sql: string): StatementSync => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = db.prepare(sql)));
    return s;
  };
  return {
    save(job, owner, now, leaseMs) {
      const body = zlib.gzipSync(Buffer.from(JSON.stringify(job.exportData), "utf8"));
      q(
        `INSERT OR REPLACE INTO jobs (did, state, tier, scope, diary, export, export_bytes, counts, estimate,
           progress, started_at, updated_at, resumes, not_before, lease_owner, lease_until)
         VALUES (?, 'run', ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 0, 0, ?, ?)`,
      ).run(
        job.did,
        job.tier,
        job.scope,
        JSON.stringify(job.diary),
        body,
        body.length,
        JSON.stringify(job.counts),
        job.estimate,
        job.startedAt,
        now,
        owner,
        now + leaseMs,
      );
    },
    head(did) {
      const r = q(`SELECT ${HEAD_COLS} FROM jobs WHERE did = ?`).get(did) as Record<string, unknown> | undefined;
      return r ? toHead(r) : null;
    },
    exportOf(did) {
      const r = q("SELECT export FROM jobs WHERE did = ?").get(did) as { export: Uint8Array } | undefined;
      if (!r) return null;
      try {
        return JSON.parse(zlib.gunzipSync(r.export).toString("utf8"));
      } catch {
        return null;
      }
    },
    heads() {
      return (q(`SELECT ${HEAD_COLS} FROM jobs ORDER BY started_at`).all() as Record<string, unknown>[]).map(toHead);
    },
    claim(did, owner, now, leaseMs) {
      const r = q(
        `UPDATE jobs SET lease_owner = ?, lease_until = ?
         WHERE did = ? AND (lease_owner IS NULL OR lease_owner = ? OR lease_until IS NULL OR lease_until <= ?)`,
      ).run(owner, now + leaseMs, did, owner, now);
      return Number(r.changes) === 1;
    },
    renew(owner, now, leaseMs) {
      return Number(q("UPDATE jobs SET lease_until = ? WHERE lease_owner = ?").run(now + leaseMs, owner).changes);
    },
    cutLeases(owner, until) {
      return Number(
        q("UPDATE jobs SET lease_until = min(coalesce(lease_until, ?), ?) WHERE lease_owner = ?").run(until, until, owner)
          .changes,
      );
    },
    release(did, owner, notBefore) {
      q(
        `UPDATE jobs SET lease_owner = NULL, lease_until = NULL, not_before = coalesce(?, not_before)
         WHERE did = ? AND lease_owner = ?`,
      ).run(notBefore ?? null, did, owner);
    },
    checkpoint(did, owner, progress, now) {
      q("UPDATE jobs SET progress = ?, updated_at = ? WHERE did = ? AND lease_owner = ?").run(
        JSON.stringify(progress),
        now,
        did,
        owner,
      );
    },
    setState(did, state, now) {
      q("UPDATE jobs SET state = ?, updated_at = ? WHERE did = ?").run(state, now, did);
    },
    bumpResumes(did) {
      q("UPDATE jobs SET resumes = resumes + 1 WHERE did = ?").run(did);
      const r = q("SELECT resumes FROM jobs WHERE did = ?").get(did) as { resumes: number } | undefined;
      return r ? Number(r.resumes) : 0;
    },
    remove(did) {
      q("DELETE FROM jobs WHERE did = ?").run(did);
    },
    pruneIdleBefore(cutoff, now) {
      return Number(
        q(
          `DELETE FROM jobs WHERE updated_at < ? AND (lease_owner IS NULL OR lease_until IS NULL OR lease_until <= ?)`,
        ).run(cutoff, now).changes,
      );
    },
    totals() {
      const r = q(
        `SELECT count(*) AS jobs, coalesce(sum(state = 'signin'), 0) AS signin, coalesce(sum(export_bytes), 0) AS bytes
         FROM jobs`,
      ).get() as { jobs: number; signin: number; bytes: number };
      return { jobs: Number(r.jobs), signin: Number(r.signin), bytes: Number(r.bytes) };
    },
    schemaVersion() {
      return userVersion(db);
    },
    close() {
      db.close();
    },
  };
}
