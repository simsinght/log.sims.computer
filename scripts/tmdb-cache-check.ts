/**
 * Standalone checks for the TMDB response cache (src/lib/tmdbCache/{cache,store}.ts).
 * No test framework, no network: a fake TMDB fetcher and a fake clock. Run with
 * `node scripts/tmdb-cache-check.ts` (Node >= 22.18). Uses temp files; exits
 * non-zero on any failed check.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  HOT_MAX,
  hotSet,
  HARD_MAX_AGE_MS,
  CIRCUIT_OPEN_MS,
  TIMEOUT_MS,
  TIMEOUT_WITH_FALLBACK_MS,
  cacheKey,
  createTmdbCache,
  keyShape,
  policyFor,
  type Hot,
} from "../src/lib/tmdbCache/cache.ts";
import { TMDB_CACHE_SCHEMA_VERSION, openCacheStore, openOrRecreateCacheStore } from "../src/lib/tmdbCache/store.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tmdb-cache-check-"));

// A fake TMDB: counts calls per path, answers {id, v} or fails on demand.
interface Fake {
  calls: Map<string, number>;
  timeouts: number[];
  version: number;
  fail: null | { upstream?: number; name?: string };
  delayMs: number;
  fetchRaw: (p: string, timeoutMs: number) => Promise<unknown>;
  total(): number;
}
function fakeTmdb(): Fake {
  const f: Fake = {
    calls: new Map(),
    timeouts: [],
    version: 1,
    fail: null,
    delayMs: 0,
    async fetchRaw(p, timeoutMs) {
      f.calls.set(p, (f.calls.get(p) ?? 0) + 1);
      f.timeouts.push(timeoutMs);
      if (f.delayMs) await new Promise((r) => setTimeout(r, f.delayMs));
      if (f.fail) {
        const e = Object.assign(new Error("TMDB request failed"), f.fail);
        throw e;
      }
      return { id: Number(p.match(/\d+/)?.[0] ?? 0), v: f.version, path: p };
    },
    total() {
      return [...f.calls.values()].reduce((a, b) => a + b, 0);
    },
  };
  return f;
}

let clock = Date.parse("2026-12-01T00:00:00Z");
const now = () => clock;
const quiet = () => {};
const derive = (raw: unknown) => ({ ...(raw as object), derived: true }) as { id: number; v: number; derived: boolean };
const tick = () => new Promise((r) => setTimeout(r, 0));

function make(file: string | null, fake: Fake, limits?: { maxRows?: number; maxBytes?: number }) {
  return createTmdbCache({
    store: file ? openCacheStore(file) : null,
    fetchRaw: fake.fetchRaw,
    now,
    log: quiet,
    limits,
  });
}

console.log("keys");
check("strips api_key, sorts params", cacheKey("/tv/1?b=2&api_key=SECRET&a=1") === "/tv/1?a=1&b=2", cacheKey("/tv/1?b=2&api_key=SECRET&a=1"));
check(
  "full URL: drops origin + /3 and every credential param",
  cacheKey("https://api.themoviedb.org/3/movie/5?api_key=K&session_id=S&access_token=T&append_to_response=credits") ===
    "/movie/5?append_to_response=credits",
);
check("same request, different param order → same key", cacheKey("/x?b=1&a=2") === cacheKey("/x?a=2&b=1"));
check("plain path unchanged", cacheKey("/tv/1396/season/2") === "/tv/1396/season/2");
check("API_KEY in any case is dropped", !cacheKey("/tv/1?API_KEY=zzz").includes("zzz"));
check("log shape masks ids", keyShape("/tv/1396/season/2/episode/3?append_to_response=credits") === "/tv/:id/season/:id/episode/:id");
check("log shape masks credit ids", keyShape("/credit/52fe4a8bc3a368484e15f1e1") === "/credit/:id");
check("policies: show 12h, season 12h, episode 24h, person 3d", policyFor("/tv/1")?.freshMs === 12 * HOUR &&
  policyFor("/tv/1/season/2")?.freshMs === 12 * HOUR &&
  policyFor("/tv/1/season/2/episode/3?append_to_response=credits")?.freshMs === DAY &&
  policyFor("/person/1?append_to_response=combined_credits")?.freshMs === 3 * DAY);
check("season cast & crew share the show credits' 3d policy",
  policyFor("/tv/1/season/2/aggregate_credits")?.freshMs === 3 * DAY &&
  policyFor("/tv/1/aggregate_credits")?.freshMs === 3 * DAY);
check("search is never persisted", policyFor("/search/multi?query=x") === null);
check("hard max ≤ 6 months (TMDB terms)", HARD_MAX_AGE_MS <= 182 * DAY);

console.log("store");
{
  const file = path.join(tmp, "perm.sqlite");
  const s = openCacheStore(file);
  check("file created 0600", (fs.statSync(file).mode & 0o777) === 0o600, (fs.statSync(file).mode & 0o777).toString(8));
  check("schema version", s.schemaVersion() === TMDB_CACHE_SCHEMA_VERSION);
  s.put("/tv/1", JSON.stringify({ a: "x".repeat(10_000) }), clock);
  const row = s.get("/tv/1");
  check("round-trips JSON", !!row && JSON.parse(row.json).a.length === 10_000 && row.fetchedAt === clock);
  check("stored gzipped (bytes ≪ JSON)", s.totals().bytes < 1000, s.totals());
  s.close();
}

console.log("tiers");
{
  const fake = fakeTmdb();
  const file = path.join(tmp, "a.sqlite");
  const c1 = make(file, fake);
  const map1 = new Map<number, Hot<ReturnType<typeof derive>>>();
  const a = await c1.memo(map1, 1, "/tv/1", derive);
  check("cold: one TMDB call, derived value", fake.total() === 1 && a.derived && a.v === 1);
  const b = await c1.memo(map1, 1, "/tv/1", derive);
  check("warm: memory hit, no call, same object", fake.total() === 1 && b === a && c1.stats().hits.memory === 1);
  check("disk row written", c1.stats().rows === 1);

  // "Restart": a new engine + empty map on the same file.
  const c2 = make(file, fake);
  const map2 = new Map<number, Hot<ReturnType<typeof derive>>>();
  clock += 2 * HOUR;
  const c = await c2.memo(map2, 1, "/tv/1", derive);
  check("after restart: disk hit, no TMDB call", fake.total() === 1 && c.v === 1 && c2.stats().hits.disk === 1);
  check("disk hit populates memory", map2.has(1) && map2.get(1)!.value === c);

  // Expiry → stale-while-revalidate within grace.
  fake.version = 2;
  clock += 11 * HOUR; // 13 h old: past 12 h fresh, within 12 h grace
  const d = await c2.memo(map2, 1, "/tv/1", derive);
  check("past fresh, in grace: old value served at once", d.v === 1);
  await tick();
  await tick();
  check("…and refreshed in background (1 call)", fake.total() === 2 && map2.get(1)!.value.v === 2, fake.total());
  const e = await c2.memo(map2, 1, "/tv/1", derive);
  check("next request gets the refreshed value from memory", e.v === 2 && fake.total() === 2);

  // Disk-level grace (memory empty): served, refreshed, map updated.
  const map3 = new Map<number, Hot<ReturnType<typeof derive>>>();
  const c3 = make(file, fake);
  fake.version = 3;
  clock += 13 * HOUR;
  const f = await c3.memo(map3, 1, "/tv/1", derive);
  await tick();
  await tick();
  check("disk copy in grace served, then refreshed into memory", f.v === 2 && map3.get(1)!.value.v === 3 && fake.total() === 3);

  // Past grace: blocking fetch.
  clock += 25 * HOUR;
  fake.version = 4;
  const map4 = new Map<number, Hot<ReturnType<typeof derive>>>();
  const c4 = make(file, fake);
  const g = await c4.memo(map4, 1, "/tv/1", derive);
  check("past grace: waits for TMDB (fresh value)", g.v === 4 && fake.total() === 4 && c4.stats().misses === 1);
  check("timeout is the short one when a copy could stand in", fake.timeouts.at(-1) === TIMEOUT_WITH_FALLBACK_MS);
}

console.log("stale on error");
{
  const fake = fakeTmdb();
  const file = path.join(tmp, "b.sqlite");
  const c1 = make(file, fake);
  await c1.memo(new Map(), 7, "/tv/7", derive);
  check("no-copy request uses the long timeout", fake.timeouts[0] === TIMEOUT_MS);

  clock += 5 * DAY; // past fresh + grace, within 30 d
  fake.fail = { name: "TimeoutError" };
  const c2 = make(file, fake);
  const v = await c2.memo(new Map(), 7, "/tv/7", derive);
  check("TMDB timing out: expired copy served", v.v === 1 && c2.stats().staleServed.onError === 1);
  const before = fake.total();
  await c2.memo(new Map(), 7, "/tv/7", derive);
  check("circuit open: next request skips TMDB entirely", fake.total() === before && c2.stats().staleServed.onError === 2);
  {
    const m = new Map<number, Hot<ReturnType<typeof derive>>>();
    await c2.memo(m, 7, "/tv/7", derive);
    const hitsBefore = c2.stats().hits.memory;
    await c2.memo(m, 7, "/tv/7", derive);
    check("copy served on error is then answered from memory while the circuit is open", c2.stats().hits.memory === hitsBefore + 1);
  }
  clock += CIRCUIT_OPEN_MS + 1;
  fake.fail = { upstream: 429 };
  const w = await c2.memo(new Map(), 7, "/tv/7", derive);
  check("429 after circuit closes: tried TMDB, copy served", w.v === 1 && fake.total() === before + 1);

  clock += CIRCUIT_OPEN_MS + 1;
  fake.fail = { upstream: 404 };
  let threw404 = false;
  try {
    await c2.memo(new Map(), 7, "/tv/7", derive);
  } catch (err) {
    threw404 = (err as { upstream?: number }).upstream === 404;
  }
  check("404 is not papered over with a stale copy", threw404);

  fake.fail = { upstream: 500 };
  let threwNoCopy = false;
  try {
    await c2.memo(new Map(), 99, "/tv/99", derive);
  } catch {
    threwNoCopy = true;
  }
  check("no copy at all: error propagates as before", threwNoCopy);
  check("errors are not persisted", c2.stats().rows === 1);

  clock += HARD_MAX_AGE_MS; // copy now older than the hard max
  clock += CIRCUIT_OPEN_MS + 1;
  let threwOld = false;
  try {
    await c2.memo(new Map(), 7, "/tv/7", derive);
  } catch {
    threwOld = true;
  }
  check("copy older than hard max is never served", threwOld);
  const swept = c2.sweep();
  check("sweep prunes rows past hard max", swept.pruned === 1 && c2.stats().rows === 0, swept);
}

console.log("hot tier stands in when the disk tier is gone");
{
  const fake = fakeTmdb();
  const c = make(path.join(tmp, "c.sqlite"), fake);
  const map = new Map<number, Hot<ReturnType<typeof derive>>>();
  await c.memo(map, 3, "/tv/3", derive);
  c._closeStore();
  clock += 3 * DAY;
  fake.fail = { name: "TypeError" };
  const v = await c.memo(map, 3, "/tv/3", derive);
  check("memory copy served on TMDB failure", v.v === 1);
}

console.log("dedupe");
{
  const fake = fakeTmdb();
  fake.delayMs = 20;
  const c = make(path.join(tmp, "d.sqlite"), fake);
  const mapA = new Map<number, Hot<ReturnType<typeof derive>>>();
  const mapB = new Map<string, Hot<ReturnType<typeof derive>>>();
  const results = await Promise.all([
    c.memo(mapA, 5, "/tv/5", derive),
    c.memo(mapA, 5, "/tv/5", derive),
    c.memo(mapB, "tv:5", "/tv/5", derive), // another call sharing the request
    c.memo(mapA, 5, "/tv/5", derive),
  ]);
  check("4 concurrent identical requests → 1 TMDB call", fake.total() === 1, fake.total());
  check("all callers got the value", results.every((r) => r.id === 5) && mapB.has("tv:5"));
}

console.log("disabled");
{
  const fake = fakeTmdb();
  const c = make(null, fake);
  const map = new Map<number, Hot<ReturnType<typeof derive>>>();
  await c.memo(map, 1, "/tv/1", derive);
  clock += 400 * DAY;
  const v = await c.memo(map, 1, "/tv/1", derive);
  check("disabled: memory never expires (original behaviour)", v.v === 1 && fake.total() === 1);
  check("disabled: second engine (restart) refetches", (await make(null, fake).memo(new Map(), 1, "/tv/1", derive)) && fake.total() === 2);
  const s = c.stats();
  check("disabled stats", s.enabled === false && s.rows === undefined);
  fake.fail = { upstream: 500 };
  let threw = false;
  try {
    await c.memo(new Map(), 2, "/tv/2", derive);
  } catch {
    threw = true;
  }
  check("disabled: errors propagate", threw);
}

console.log("corrupted file");
{
  const file = path.join(tmp, "corrupt.sqlite");
  fs.writeFileSync(file, Buffer.from("this is not a sqlite database".repeat(200)));
  let threw = false;
  try {
    openCacheStore(file);
  } catch {
    threw = true;
  }
  check("opening a corrupted file throws", threw);
  const { store, recreated } = openOrRecreateCacheStore(file);
  check("…and the app's open path recreates it empty (it is only a cache)", recreated && store.totals().rows === 0);
  check("recreated file is 0600", (fs.statSync(file).mode & 0o777) === 0o600);
  store.close();
  // A file that can't be recreated either (unwritable dir) → disabled engine.
  const ro = path.join(tmp, "ro");
  fs.mkdirSync(ro, { mode: 0o500 });
  let roThrew = false;
  try {
    openOrRecreateCacheStore(path.join(ro, "x.sqlite"));
  } catch {
    roThrew = true;
  }
  check("unopenable location throws (tmdb.ts then runs memory-only)", roThrew);
  fs.chmodSync(ro, 0o700);
  const fake = fakeTmdb();
  const c = createTmdbCache({ store: null, disabledReason: "file failed to open", fetchRaw: fake.fetchRaw, now, log: quiet });
  await c.memo(new Map(), 1, "/tv/1", derive);
  check("disabled engine still serves from TMDB", fake.total() === 1 && c.stats().disabledReason === "file failed to open");
}

console.log("eviction");
{
  const fake = fakeTmdb();
  const c = make(path.join(tmp, "e.sqlite"), fake, { maxRows: 5 });
  for (let i = 1; i <= 8; i++) {
    clock += 1000;
    await c.memo(new Map(), i, `/tv/${i}`, derive);
  }
  // Touch /tv/1 via a disk hit so it is recently used.
  clock += 1000;
  await c.memo(new Map(), 1, "/tv/1", derive);
  const r = c.sweep();
  check("sweep evicts down to the row cap", r.evicted === 3 && c.stats().rows === 5, { r, rows: c.stats().rows });
  const before = fake.total();
  await c.memo(new Map(), 1, "/tv/1", derive);
  check("recently used row survived (LRU)", fake.total() === before);
  await c.memo(new Map(), 2, "/tv/2", derive);
  check("least recently used row was evicted", fake.total() === before + 1);

  const cb = make(path.join(tmp, "f.sqlite"), fake, { maxBytes: 1 });
  await cb.memo(new Map(), 1, "/tv/1", derive);
  cb.sweep();
  check("byte cap enforced", cb.stats().rows === 0);
}

console.log("hot maps: bounded, least recently used out first");
{
  const m = new Map<number, string>();
  for (let i = 0; i < 10; i++) hotSet(m, i, `v${i}`, 5);
  check("never past its bound", m.size === 5, m.size);
  check("the oldest went first", [...m.keys()].join() === "5,6,7,8,9", [...m.keys()]);
  hotSet(m, 5, "v5", 5); // used again
  hotSet(m, 10, "v10", 5);
  check("a re-used entry stays", m.has(5) && !m.has(6), [...m.keys()]);
  check("default bound is HOT_MAX", HOT_MAX >= 1000);
  // memo keeps the call's map under HOT_MAX too.
  const c = make(path.join(tmp, "h.sqlite"), fakeTmdb());
  const hot = new Map<number, Hot<ReturnType<typeof derive>>>();
  for (let i = 0; i < HOT_MAX + 25; i++) await c.memo(hot, i, `/tv/${i}`, derive);
  check("memo's hot map stays at HOT_MAX", hot.size === HOT_MAX, hot.size);
}

fs.rmSync(tmp, { recursive: true, force: true });
if (failures) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall checks passed");
