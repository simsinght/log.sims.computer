/**
 * WAL checkpoints off the main thread, for the server's SQLite files.
 *
 * In WAL mode SQLite copies the log back into the database (a checkpoint)
 * on its own, inside whichever COMMIT takes the log past ~1000 pages
 * (4 MB). node:sqlite is synchronous, so that COMMIT holds the event loop
 * for the whole copy and its fsync: ~12 ms of a 14 ms transaction on a
 * laptop, and on the production server's disk one appview write
 * transaction of 435 ms (metrics, 2026-12-29: `appview.writeTxMaxMs`
 * during a sign-in's backfill). Here the automatic checkpoint is turned off
 * on the app's connection and a worker thread with its own connection to
 * the same file runs `wal_checkpoint(PASSIVE)` instead: it never takes the
 * write lock or waits for readers, so the app keeps reading and writing
 * while it copies.
 *
 * When: after a commit, if no checkpoint is running (`noteCommit`), and
 * again when one ends if commits came in meanwhile. Nothing runs while
 * nothing is written: no timer, no polling. A worker that can't start or
 * fails turns SQLite's own automatic checkpoint back on (the old
 * behaviour). The worker is unref'd (never keeps the process alive) and its
 * code is inline (eval), so nothing has to be traced into Next's standalone
 * output.
 *
 * Counts and timings only: the longest checkpoint per sample under
 * `peakName`. Erasable TS, relative imports (strip-types).
 */
import { Worker } from "node:worker_threads";
import type { DatabaseSync } from "node:sqlite";
import { peak, type PeakName } from "./metrics/counters.ts";

const WORKER_SRC = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
const db = new DatabaseSync(workerData.file);
db.exec("PRAGMA busy_timeout = 250");
db.exec("PRAGMA wal_autocheckpoint = 0");
const closed = new Int32Array(workerData.closed);
// Read the database file through once, so the OS has its pages in memory
// before the app's first queries need them (after a restart on a small
// server they are often gone, and each cold page is a disk read inside a
// synchronous call on the event loop). Off the app's thread; best effort.
if (workerData.warmBytes > 0) {
  const fs = require("node:fs");
  const t = performance.now();
  let read = 0;
  try {
    for (const f of [workerData.file, workerData.file + "-wal"]) {
      let fd;
      try { fd = fs.openSync(f, "r"); } catch { continue; }
      const buf = Buffer.allocUnsafe(1 << 20);
      try {
        let n;
        while (read < workerData.warmBytes && (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) read += n;
      } finally { fs.closeSync(fd); }
    }
  } catch {}
  parentPort.postMessage({ warm: true, ms: performance.now() - t, bytes: read });
}
parentPort.on("message", (m) => {
  if (m && typeof m === "object" && Array.isArray(m.counts)) {
    // Row counts for the metrics, read here rather than on the app's thread.
    try {
      const out = m.counts.map((sql) => Number(db.prepare(sql).get().n));
      parentPort.postMessage({ countsReply: m.id, counts: out });
    } catch (e) {
      parentPort.postMessage({ countsReply: m.id, counts: null });
    }
    return;
  }
  if (m === "close") {
    try { db.close(); } catch {}
    Atomics.store(closed, 0, 1);
    Atomics.notify(closed, 0);
    process.exit(0);
  }
  const t = performance.now();
  try {
    const r = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
    parentPort.postMessage({ ok: true, ms: performance.now() - t, log: Number(r.log), done: Number(r.checkpointed) });
  } catch (e) {
    parentPort.postMessage({ ok: false, ms: performance.now() - t, error: String((e && (e.code || e.name)) || "unknown") });
  }
});
`;

/** SQLite's default (pages), put back when the worker is unavailable. */
const DEFAULT_AUTOCHECKPOINT = 1000;

export interface Checkpointer {
  /** A write transaction committed on the app's connection. Never throws. */
  noteCommit(): void;
  /** `SELECT COUNT(*) AS n …` statements run on the worker's connection (null: no worker, or failed). */
  counts(sqls: string[]): Promise<number[] | null>;
  /** Resolves when no checkpoint is running or due (tests, close). */
  idle(): Promise<void>;
  /** Checkpoints running or done, failures, and whether the worker is in use. */
  state(): { running: boolean; runs: number; failures: number; active: boolean; warmed: { ms: number; bytes: number } | null };
  /** Stops the worker (after the running checkpoint). */
  close(): void;
}

export function createCheckpointer(
  db: DatabaseSync,
  file: string,
  opts: {
    peakName?: PeakName;
    /** Read up to this many bytes of the file (and its WAL) once, off the thread, to warm the OS cache. */
    warmBytes?: number;
    warmPeakName?: PeakName;
    log?: (msg: string, fields?: Record<string, unknown>) => void;
  } = {},
): Checkpointer {
  const log = opts.log ?? (() => {});
  let worker: Worker | null = null;
  let running = false;
  let due = false;
  let runs = 0;
  let failures = 0;
  let warmed: { ms: number; bytes: number } | null = null;
  const countWaiters = new Map<number, (v: number[] | null) => void>();
  let countSeq = 0;
  let waiters: (() => void)[] = [];
  // Set by the worker once its connection is closed (see close()).
  const closedFlag = new Int32Array(new SharedArrayBuffer(4));

  const fallBack = (why: string) => {
    if (!worker) return;
    const w = worker;
    worker = null;
    running = false;
    due = false;
    try {
      db.exec(`PRAGMA wal_autocheckpoint = ${DEFAULT_AUTOCHECKPOINT}`);
    } catch {
      // the connection is gone
    }
    log("checkpoint worker off; SQLite checkpoints on its own again", { why });
    for (const r of countWaiters.values()) r(null);
    countWaiters.clear();
    void w.terminate().catch(() => {});
    for (const f of waiters.splice(0)) f();
  };

  try {
    worker = new Worker(WORKER_SRC, { eval: true, workerData: { file, closed: closedFlag.buffer, warmBytes: opts.warmBytes ?? 0 } });
    db.exec("PRAGMA wal_autocheckpoint = 0");
    worker.on("message", (m: { ok: boolean; ms: number; error?: string; warm?: boolean; bytes?: number; countsReply?: number; counts?: number[] | null }) => {
      if (m.countsReply !== undefined) {
        const r = countWaiters.get(m.countsReply);
        countWaiters.delete(m.countsReply);
        r?.(m.counts ?? null);
        return;
      }
      if (m.warm) {
        warmed = { ms: m.ms, bytes: m.bytes ?? 0 };
        if (opts.warmPeakName) peak(opts.warmPeakName, m.ms);
        return;
      }
      running = false;
      runs++;
      if (opts.peakName) peak(opts.peakName, m.ms);
      if (!m.ok) {
        failures++;
        if (failures >= 3) return fallBack(m.error ?? "failed");
      } else failures = 0;
      if (due) start();
      else for (const f of waiters.splice(0)) f();
    });
    worker.on("error", (err) => fallBack((err as { name?: string })?.name ?? "error"));
    worker.on("exit", () => fallBack("exited"));
    // After the listeners: adding a "message" listener refs the worker again.
    worker.unref();
  } catch (err) {
    worker = null;
    try {
      db.exec(`PRAGMA wal_autocheckpoint = ${DEFAULT_AUTOCHECKPOINT}`);
    } catch {
      // ignore
    }
    log("checkpoint worker unavailable; SQLite checkpoints on its own", { error: (err as { name?: string })?.name ?? "unknown" });
  }

  function start(): void {
    if (!worker) return;
    due = false;
    running = true;
    worker.postMessage("checkpoint");
  }

  return {
    noteCommit() {
      if (!worker) return;
      if (running) due = true;
      else start();
    },
    counts(sqls: string[]): Promise<number[] | null> {
      if (!worker) return Promise.resolve(null);
      const id = ++countSeq;
      worker.postMessage({ counts: sqls, id });
      return new Promise((r) => countWaiters.set(id, r));
    },
    idle() {
      if (!running && !due) return Promise.resolve();
      // Someone waits on it: keep the process alive until it ends.
      const w = worker;
      w?.ref();
      return new Promise<void>((r) =>
        waiters.push(() => {
          w?.unref();
          r();
        }),
      );
    },
    state() {
      return { running, runs, failures, active: worker !== null, warmed };
    },
    close() {
      const w = worker;
      worker = null;
      if (!w) return;
      w.removeAllListeners("exit");
      w.postMessage("close");
      // Wait (at most 1 s) for the worker to finish its checkpoint and close
      // its connection, so the file can be reopened at once (a check, a
      // recreate) without "database is locked". Only ever at close.
      Atomics.wait(closedFlag, 0, 0, 1000);
      for (const f of waiters.splice(0)) f();
      waiters = [];
    },
  };
}
