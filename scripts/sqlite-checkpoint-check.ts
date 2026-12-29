/**
 * Checks the WAL checkpoint worker (src/lib/sqliteCheckpointer.ts) and the
 * write-transaction attribution (src/lib/appview/store.ts tx kinds):
 * SQLite's automatic checkpoint is off on the app's connection and the
 * worker checkpoints after commits, at most one at a time, until the log is
 * fully copied; a burst is coalesced; a worker that dies turns the automatic
 * checkpoint back on; a process with the worker running still exits; the
 * appview store's transactions report their kind, their COMMIT time and the
 * worker's checkpoint time as peaks; the TMDB cache store gets a worker too.
 *
 * Temp files, no network. Run with `node scripts/sqlite-checkpoint-check.ts`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createCheckpointer } from "../src/lib/sqliteCheckpointer.ts";
import { openStore } from "../src/lib/appview/store.ts";
import { openCacheStore } from "../src/lib/tmdbCache/store.ts";
import { resetCounters, takePeaks } from "../src/lib/metrics/counters.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tvlog-ckpt-"));
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

console.log("checkpoint worker");
{
  const file = path.join(dir, "a.sqlite");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
  db.exec("CREATE TABLE t (k INTEGER PRIMARY KEY, v TEXT)");
  const ck = createCheckpointer(db, file);
  const auto = (db.prepare("PRAGMA wal_autocheckpoint").get() as { wal_autocheckpoint: number }).wal_autocheckpoint;
  check("automatic checkpoint off on the app's connection", auto === 0, auto);
  check("worker active", ck.state().active);
  const ins = db.prepare("INSERT INTO t (v) VALUES (?)");
  for (let c = 0; c < 40; c++) {
    db.exec("BEGIN IMMEDIATE");
    for (let i = 0; i < 200; i++) ins.run("x".repeat(400));
    db.exec("COMMIT");
    ck.noteCommit();
    if (c % 4 === 0) await new Promise((r) => setImmediate(r));
  }
  check("one checkpoint at a time, a burst coalesced", ck.state().running && ck.state().runs < 40, ck.state());
  await ck.idle();
  check("checkpoints ran", ck.state().runs >= 1 && ck.state().failures === 0, ck.state());
  const r = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get() as { log: number; checkpointed: number };
  check("the log is fully copied once idle", Number(r.log) === Number(r.checkpointed), r);
  check("rows all there", (db.prepare("SELECT count(*) AS n FROM t").get() as { n: number }).n === 8000);
  ck.close();
  db.close();
}

console.log("checkpoint worker: falls back when the worker dies");
{
  // A worker that can't open its file fails each checkpoint; after three it
  // is dropped and SQLite's own automatic checkpoint comes back.
  const logs: string[] = [];
  const bad = new DatabaseSync(":memory:");
  const ck2 = createCheckpointer(bad, path.join(dir, "nope", "missing.sqlite"), { log: (m) => logs.push(m), warmBytes: 1 << 20 });
  for (let i = 0; i < 6 && ck2.state().active; i++) {
    ck2.noteCommit();
    await new Promise((r) => setTimeout(r, 150));
  }
  const auto = (bad.prepare("PRAGMA wal_autocheckpoint").get() as { wal_autocheckpoint: number }).wal_autocheckpoint;
  check("a worker that can't open the file: automatic checkpoint back on", !ck2.state().active && auto === 1000, { state: ck2.state(), auto, logs });
  check("logged once, without the path", logs.length === 1 && !logs[0].includes(dir), logs);
  check("no warm-up read when the worker fell back", ck2.state().warmed === null);
  ck2.close();
  bad.close();
}

console.log("checkpoint worker: warms the file once, off the thread");
{
  const file = path.join(dir, "w.sqlite");
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v TEXT)");
  db.exec("BEGIN");
  const ins = db.prepare("INSERT INTO t VALUES (?)");
  for (let i = 0; i < 2000; i++) ins.run("z".repeat(1000));
  db.exec("COMMIT");
  const ck = createCheckpointer(db, file, { warmBytes: 64 * 1024 * 1024 });
  ck.noteCommit();
  await ck.idle();
  const w = ck.state().warmed;
  check("the worker read the file through before its first checkpoint", w !== null && w.bytes >= fs.statSync(file).size, w);
  for (let i = 0; i < 3; i++) {
    db.exec("INSERT INTO t VALUES ('again')");
    ck.noteCommit();
    await ck.idle();
  }
  check("read once per worker (later checkpoints don't read again)", ck.state().warmed === w);
  ck.close();
  db.close();
}

console.log("checkpoint worker: never keeps the process alive");
{
  const probe = `
    const { createCheckpointer } = await import(${JSON.stringify(path.join(ROOT, "src/lib/sqliteCheckpointer.ts"))});
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    const f = ${JSON.stringify(path.join(dir, "c.sqlite"))};
    const db = new DatabaseSync(f); db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t (v)");
    const ck = createCheckpointer(db, f); db.exec("INSERT INTO t VALUES (1)"); ck.noteCommit(); await ck.idle();
    db.exec("INSERT INTO t VALUES (2)"); ck.noteCommit();
    console.log("started");
  `;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", probe], { encoding: "utf8", timeout: 10_000 });
  check("process exits with the worker running", r.status === 0 && r.stdout.includes("started") && Date.now() - t0 < 5000, { status: r.status, err: r.stderr.slice(0, 300) });
}

console.log("appview store: transaction kinds, commit and checkpoint peaks");
{
  resetCounters();
  const file = path.join(dir, "appview.sqlite");
  const s = openStore(file);
  const DID = "did:plc:ckptcheck000000000000";
  const WATCH = "at.stim.tv.log";
  s.upsertAccount({ did: DID, handle: "c.test", pds: "https://pds.test", routing: "public", diarySpace: null, watchlistSpace: null });
  const rows = Array.from({ length: 900 }, (_, i) => ({
    collection: WATCH,
    rkey: "3k" + i.toString(36).padStart(8, "0"),
    cid: `c${i}`,
    source: "repo" as const,
    value: { tmdbId: "1", mediaType: "tv", season: 1, episode: 1 + (i % 9), watchedAt: "2026-01-01T00:00:00Z" },
  }));
  s.clearStage(DID);
  for (let i = 0; i < rows.length; i += 100) s.stagePage(DID, rows.slice(i, i + 100));
  await s.commitStageChunked(DID, [WATCH], new Set(), { pages: 9, ms: 1, at: Date.now() });
  s.applyUpsert(DID, WATCH, "3zz", "cz", "repo", rows[0].value);
  await s.checkpointIdle();
  const p = takePeaks();
  check("kinds: stage, commit and live", ["stage", "commit", "live"].every((k) => typeof p[`appview.writeTxMaxMs.${k}`] === "number"), Object.keys(p));
  check("commit time and the worker's checkpoint time", typeof p["appview.commitMaxMs"] === "number" && typeof p["appview.checkpointMaxMs"] === "number", p);
  check("the overall longest is the longest of the kinds", Math.abs(p["appview.writeTxMaxMs"] - Math.max(...["stage", "commit", "live"].map((k) => p[`appview.writeTxMaxMs.${k}`]))) < 1e-9);
  check("a Popfeed checkpoint request is a no-op while the worker runs", (() => {
    const t = performance.now();
    s.popfeedCheckpoint();
    return performance.now() - t < 50;
  })());
  check("rows indexed", s.derivedCounts(DID).watches === 901);
  const first = s.tableCountsSoon();
  for (let i = 0; i < 40 && !s.tableCountsSoon(); i++) await new Promise((r) => setTimeout(r, 25));
  const later = s.tableCountsSoon();
  check("row counts come from the worker: none at first, then the counts", first === null && later?.records === 901 && later?.accounts === 1, { first, later });
  s.close();
}

console.log("TMDB cache store: its own worker and write peak");
{
  resetCounters();
  const file = path.join(dir, "tmdb.sqlite");
  const c = openCacheStore(file, { checkpointPeak: "tmdbCache.checkpointMaxMs", writePeak: "tmdbCache.writeMaxMs" });
  for (let i = 0; i < 50; i++) c.put(`/tv/${i}`, JSON.stringify({ id: i, pad: "y".repeat(2000) }), Date.now());
  await new Promise((r) => setTimeout(r, 300));
  const p = takePeaks();
  check("write peak and checkpoint peak", typeof p["tmdbCache.writeMaxMs"] === "number" && typeof p["tmdbCache.checkpointMaxMs"] === "number", p);
  check("reads back", c.get("/tv/7")?.json.includes('"id":7') === true);
  c.close();
}

fs.rmSync(dir, { recursive: true, force: true });
if (failures) {
  console.log(`\n${failures} sqlite-checkpoint check(s) FAILED`);
  process.exit(1);
}
console.log("\nall sqlite-checkpoint checks passed");
