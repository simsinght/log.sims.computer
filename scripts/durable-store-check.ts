/**
 * Checks the durable stores' file writes (src/lib/durableStore.ts): a set()
 * returns without touching the disk; a burst of changes is coalesced into
 * one or two writes with the latest state; at most one write per file is in
 * flight; the file is always one complete JSON version (temp file, fsync,
 * rename; no temp files left; 0600); a newer synchronous flush is never
 * replaced by an older write still in flight; a failed write is logged and
 * retried by the next change; and, in child processes, a SIGTERM writes
 * what is pending and everything after it synchronously, a process exit
 * writes what is pending, and a new process reads the last state (a
 * restart keeps the sign-in).
 *
 * Temp directories only, no network. Run with `node scripts/durable-store-check.ts`.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tvlog-durable-"));
process.env.TVLOG_DATA_DIR = dir;
const ds = await import("../src/lib/durableStore.ts");
const file = (name: string) => path.join(dir, `${name}.json`);
const readJson = (name: string) => JSON.parse(fs.readFileSync(file(name), "utf8")) as Record<string, unknown>;

// Count renames (= writes that landed) and concurrent opens of temp files.
const realRename = fs.renameSync;
let renames = 0;
fs.renameSync = ((a: fs.PathLike, b: fs.PathLike) => {
  renames++;
  return realRename(a, b);
}) as typeof fs.renameSync;
const realOpen = fs.promises.open;
let inFlight = 0;
let maxInFlight = 0;
fs.promises.open = (async (...args: Parameters<typeof fs.promises.open>) => {
  inFlight++;
  maxInFlight = Math.max(maxInFlight, inFlight);
  const fh = await realOpen(...args);
  const close = fh.close.bind(fh);
  fh.close = async () => {
    inFlight--;
    return close();
  };
  return fh;
}) as typeof fs.promises.open;

console.log("durable store: asynchronous, coalesced, atomic");
{
  const m = ds.openKeyValueMap<{ n: number }>("sessions-a");
  const t = performance.now();
  for (let i = 0; i < 200; i++) m.set(`k${i % 20}`, { n: i });
  const setMs = performance.now() - t;
  check("set() does not write synchronously", !fs.existsSync(file("sessions-a")) && renames === 0, { renames });
  check("200 sets are quick (no fsync each)", setMs < 50, setMs);
  await ds.settlePendingWrites();
  check("a burst of 200 sets is one write", renames === 1, renames);
  const data = readJson("sessions-a");
  check("the latest state was written", Object.keys(data).length === 20 && (data.k19 as { n: number }).n === 199, data.k19);
  check("file is 0600", (fs.statSync(file("sessions-a")).mode & 0o777) === 0o600);

  // Changes while a write is in flight: at most one write at a time; every
  // read of the file in between is one whole version.
  renames = 0;
  maxInFlight = 0;
  let torn = 0;
  for (let round = 0; round < 30; round++) {
    m.set(`r${round}`, { n: round });
    if (round % 3 === 0) m.delete(`k${round % 20}`);
    await new Promise((r) => setImmediate(r));
    try {
      readJson("sessions-a");
    } catch {
      torn++;
    }
  }
  await ds.settlePendingWrites();
  check("at most one write in flight per file", maxInFlight === 1, maxInFlight);
  check("never a torn file", torn === 0, torn);
  check("fewer writes than changes", renames > 0 && renames <= 30, renames);
  const after = readJson("sessions-a");
  check("final state on disk", "r29" in after && !("k0" in after) && !("k3" in after), Object.keys(after).length);
  check("no temp files left", fs.readdirSync(dir).every((f) => !f.endsWith(".tmp")), fs.readdirSync(dir));
  check("nothing behind", ds.pendingWriteCounts().behind === 0, ds.pendingWriteCounts());

  // A delete of a missing key writes nothing.
  renames = 0;
  m.delete("nope");
  await ds.settlePendingWrites();
  check("a no-op delete writes nothing", renames === 0);
}

console.log("durable store: a synchronous flush is never undone by an older write");
{
  const m = ds.openKeyValueMap<string>("sessions-b");
  m.set("a", "old");
  // Let the write start (open, write) but flush synchronously before it renames.
  await new Promise((r) => setImmediate(r));
  m.set("a", "new");
  ds.flushPendingWritesSync();
  check("sync flush wrote the newest", readJson("sessions-b").a === "new");
  await ds.settlePendingWrites();
  check("the older in-flight write did not land over it", readJson("sessions-b").a === "new", readJson("sessions-b"));
  check("no temp files left", fs.readdirSync(dir).every((f) => !f.endsWith(".tmp")));
}

console.log("durable store: a failed write is logged and retried by the next change");
{
  const m = ds.openKeyValueMap<string>("sessions-c");
  const errs: unknown[] = [];
  const realErr = console.error;
  console.error = (...a: unknown[]) => errs.push(a);
  fs.chmodSync(dir, 0o500);
  m.set("x", "1");
  await ds.settlePendingWrites();
  console.error = realErr;
  fs.chmodSync(dir, 0o700);
  check("failure logged by file name and code only", errs.length === 1 && JSON.stringify(errs[0]).includes("sessions-c.json") && !JSON.stringify(errs[0]).includes('"1"'), errs);
  check("in memory still right", m.get("x") === "1");
  check("behind after the failure (no retry loop)", ds.pendingWriteCounts().behind === 1);
  m.set("y", "2");
  await ds.settlePendingWrites();
  check("next change writes both", readJson("sessions-c").x === "1" && readJson("sessions-c").y === "2");
}

fs.renameSync = realRename;
fs.promises.open = realOpen;

console.log("durable store: shutdown, exit and restart (child processes)");
{
  const child = (code: string) =>
    spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], {
      encoding: "utf8",
      timeout: 15_000,
      env: { ...process.env, TVLOG_DATA_DIR: dir },
    });
  const mod = JSON.stringify(path.join(ROOT, "src/lib/durableStore.ts"));
  // SIGTERM: what is pending is written at the signal; later sets synchronously.
  const r1 = child(`
    import fs from "node:fs";
    const ds = await import(${mod});
    const m = ds.openKeyValueMap("oauth-sessions-t");
    m.set("did:plc:aaaa", { refresh: "r1" });
    process.on("SIGTERM", () => {
      const onDisk = fs.existsSync(${JSON.stringify(file("oauth-sessions-t"))});
      m.set("did:plc:bbbb", { refresh: "r2" });
      const now = JSON.parse(fs.readFileSync(${JSON.stringify(file("oauth-sessions-t"))}, "utf8"));
      console.log(JSON.stringify({ onDisk, afterSignal: Object.keys(now) }));
      process.exit(0);
    });
    process.kill(process.pid, "SIGTERM");
  `);
  let out1: { onDisk?: boolean; afterSignal?: string[] } = {};
  try {
    out1 = JSON.parse(r1.stdout.trim().split("\n").pop() ?? "{}");
  } catch {
    // reported below
  }
  check("SIGTERM writes the pending change at the signal", out1.onDisk === true, { out: r1.stdout, err: r1.stderr.slice(0, 400) });
  check("a change after the signal is written at once", (out1.afterSignal ?? []).join() === "did:plc:aaaa,did:plc:bbbb", out1);

  // exit: a pending change is written by the exit backstop.
  const r2 = child(`
    const ds = await import(${mod});
    const m = ds.openKeyValueMap("oauth-sessions-e");
    m.set("did:plc:cccc", { refresh: "r3" });
    process.exit(0);
  `);
  check("process exit writes the pending change", r2.status === 0 && readJson("oauth-sessions-e")["did:plc:cccc"] !== undefined, r2.stderr.slice(0, 400));

  // Restart: a new process reads the last state.
  const r3 = child(`
    const ds = await import(${mod});
    const m = ds.openKeyValueMap("oauth-sessions-t");
    console.log(JSON.stringify(m.get("did:plc:bbbb") ?? null));
  `);
  check("a new process reads the sign-in back", r3.stdout.trim() === JSON.stringify({ refresh: "r2" }), r3.stdout);
}

fs.rmSync(dir, { recursive: true, force: true });
if (failures) {
  console.log(`\n${failures} durable-store check(s) FAILED`);
  process.exit(1);
}
console.log("\nall durable-store checks passed");
