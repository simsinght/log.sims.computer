/**
 * The resource-metrics history's ONE SQL module: `metrics.sqlite` under
 * TVLOG_DATA_DIR, one row per sample (./core.ts Sample, as JSON).
 *
 * A separate file, not a table in appview.sqlite: it holds no user data, so
 * it can be read, copied or deleted without touching the index (which holds
 * private notes); the appview can be off (TVLOG_APPVIEW=off) or rebuilt from
 * the PDS (delete the file) without losing the history that measures it; and
 * its writes never take the appview's write lock or grow its WAL. The cost is
 * one more small file handle.
 *
 * Retention: 5-minute samples for 30 days; older ones are rolled up into one
 * row per clock hour, kept 180 days. At under 1 KB a row (measured: ~0.65 KB
 * idle) that is under 9 MB + 5 MB.
 *
 * Same conventions as the appview and TMDB cache stores: `node:sqlite`
 * through process.getBuiltinModule, a 0600 file, WAL, a short busy timeout, a
 * `user_version` ladder. Only relative imports (strip-types).
 */
import fs from "node:fs";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { DAY, HOUR, mergeSamples, rollupHourly, type Resolution, type Sample } from "./core.ts";

export const RETAIN_5M_MS = 30 * DAY;
export const RETAIN_1H_MS = 180 * DAY;

const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE samples (
    res TEXT NOT NULL,       -- '5m' | '1h'
    ts INTEGER NOT NULL,     -- end of the period, ms epoch
    json TEXT NOT NULL,      -- ./core.ts Sample
    PRIMARY KEY (res, ts)
  ) WITHOUT ROWID;
  `,
];

export const METRICS_SCHEMA_VERSION = MIGRATIONS.length;

type SqliteModule = typeof import("node:sqlite");

function loadSqlite(): SqliteModule {
  const mod = process.getBuiltinModule?.("node:sqlite") as SqliteModule | undefined;
  if (!mod?.DatabaseSync) throw new Error(`node:sqlite is not available in Node ${process.version}`);
  return mod;
}

export interface MetricsStore {
  file: string;
  insert(sample: Sample): void;
  range(res: Resolution, sinceTs: number, untilTs?: number): Sample[];
  latest(): Sample | null;
  /** Rolls 5-minute rows past retention into hours, drops hours past theirs. */
  prune(now: number): { rolledUp: number; hoursWritten: number; hoursDropped: number };
  count(res: Resolution): number;
  bytes(): number;
  close(): void;
}

export function openMetricsStore(file: string): MetricsStore {
  const { DatabaseSync } = loadSqlite();
  if (file !== ":memory:") {
    const fd = fs.openSync(file, "a", 0o600);
    fs.closeSync(fd);
    fs.chmodSync(file, 0o600);
  }
  const db: DatabaseSync = new DatabaseSync(file);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA busy_timeout = 250");
    migrate(db);
  } catch (err) {
    try {
      db.close();
    } catch {
      // ignore
    }
    throw err;
  }
  return makeStore(db, file);
}

/** Opens the file; one that won't open (corrupt, newer schema) is replaced. */
export function openOrRecreateMetricsStore(file: string): { store: MetricsStore; recreated: boolean } {
  try {
    return { store: openMetricsStore(file), recreated: false };
  } catch {
    for (const f of [file, `${file}-wal`, `${file}-shm`]) fs.rmSync(f, { force: true });
    return { store: openMetricsStore(file), recreated: true };
  }
}

function migrate(db: DatabaseSync): void {
  let v = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (v > MIGRATIONS.length) throw new Error(`metrics schema v${v} is newer than this build (v${MIGRATIONS.length})`);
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

function parse(json: string): Sample | null {
  try {
    const s = JSON.parse(json) as Sample;
    return s && typeof s.ts === "number" && s.d && s.g ? s : null;
  } catch {
    return null;
  }
}

function makeStore(db: DatabaseSync, file: string): MetricsStore {
  const cache = new Map<string, StatementSync>();
  const q = (sql: string): StatementSync => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  const rows = (res: Resolution, since: number, until: number): Sample[] =>
    (q("SELECT json FROM samples WHERE res = ? AND ts > ? AND ts <= ? ORDER BY ts").all(res, since, until) as { json: string }[])
      .map((r) => parse(r.json))
      .filter((s): s is Sample => s !== null);

  return {
    file,
    insert(sample) {
      q("INSERT OR REPLACE INTO samples (res, ts, json) VALUES (?, ?, ?)").run(sample.res, sample.ts, JSON.stringify(sample));
    },
    range(res, sinceTs, untilTs = Number.MAX_SAFE_INTEGER) {
      return rows(res, sinceTs, untilTs);
    },
    latest() {
      const r = q("SELECT json FROM samples WHERE res = '5m' ORDER BY ts DESC LIMIT 1").get() as { json: string } | undefined;
      return r ? parse(r.json) : null;
    },
    prune(now) {
      // Whole hours only, so each hour is rolled up exactly once.
      const cutoff = Math.floor((now - RETAIN_5M_MS) / HOUR) * HOUR;
      const old = rows("5m", 0, cutoff);
      const hours = rollupHourly(old);
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const h of hours) {
          // An hour already rolled up (shouldn't happen) is merged, not lost.
          const prev = q("SELECT json FROM samples WHERE res = '1h' AND ts = ?").get(h.ts) as { json: string } | undefined;
          const prevSample = prev ? parse(prev.json) : null;
          const merged = prevSample ? { ...(mergeSamples([prevSample, h], "1h") ?? h), ts: h.ts } : h;
          q("INSERT OR REPLACE INTO samples (res, ts, json) VALUES ('1h', ?, ?)").run(h.ts, JSON.stringify(merged));
        }
        const rolled = Number(q("DELETE FROM samples WHERE res = '5m' AND ts <= ?").run(cutoff).changes);
        const dropped = Number(q("DELETE FROM samples WHERE res = '1h' AND ts <= ?").run(now - RETAIN_1H_MS).changes);
        db.exec("COMMIT");
        return { rolledUp: rolled, hoursWritten: hours.length, hoursDropped: dropped };
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    count(res) {
      return (q("SELECT COUNT(*) AS n FROM samples WHERE res = ?").get(res) as { n: number }).n;
    },
    bytes() {
      if (file === ":memory:") return 0;
      let total = 0;
      for (const f of [file, `${file}-wal`]) {
        try {
          total += fs.statSync(f).size;
        } catch {
          // absent
        }
      }
      return total;
    },
    close() {
      db.close();
    },
  };
}
