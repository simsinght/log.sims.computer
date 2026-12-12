// Offline checks for the friend/guest tiers (src/lib/tiers) and the TMDB
// cache's admit hook. No network, no accounts: the owner's follow list and
// handle resolution are stubs, the clock is fake, files go to a temp dir.
// Loads the EXACT modules the app uses via Node's native type-stripping.
// Run: node scripts/tiers-check.mjs (Node >= 22.18). Exits non-zero on failure.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createTiers, OVERRIDES_FILE, CACHE_FILE, SEEN_FILE } from "../src/lib/tiers/core.ts";
import { createTokenBuckets } from "../src/lib/tiers/bucket.ts";
import { createImportQueue } from "../src/lib/tiers/importQueue.ts";
import { createTmdbCache, CIRCUIT_OPEN_MS } from "../src/lib/tmdbCache/cache.ts";

let failures = 0;
function check(name, cond, detail) {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const MIN = 60_000;
const OWNER = "did:plc:owner";
const A = "did:plc:aaaa";
const B = "did:plc:bbbb";
const C = "did:plc:cccc";
const D = "did:plc:dddd";
const E = "did:plc:eeee";
const F = "did:plc:ffff";
const G = "did:plc:gggg";
const X = "did:plc:xxxx";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "tiers-check-"));
let dirN = 0;
function tempFiles() {
  const dir = path.join(tmpRoot, String(dirN++));
  fs.mkdirSync(dir);
  const at = (n) => path.join(dir, n);
  return {
    dir,
    files: {
      readJson: (n) => {
        try {
          return JSON.parse(fs.readFileSync(at(n), "utf8"));
        } catch {
          return undefined;
        }
      },
      writeJson: (n, v) => fs.writeFileSync(at(n), JSON.stringify(v)),
      stamp: (n) => {
        try {
          const st = fs.statSync(at(n));
          return `${st.mtimeMs}:${st.size}`;
        } catch {
          return "absent";
        }
      },
      readText: (n) => fs.readFileSync(at(n), "utf8"),
    },
    write: (n, text) => fs.writeFileSync(at(n), text),
  };
}

// A stub follow list: `pages` is an array of DID arrays; `fail` throws;
// `hang` never answers. Counts calls.
function stubFollows() {
  const s = {
    pages: [[A, B], [C]],
    fail: false,
    hang: false,
    calls: 0,
    fetchFollowsPage: async (cursor) => {
      s.calls++;
      if (s.hang) return new Promise(() => {});
      if (s.fail) throw Object.assign(new Error("boom"), { status: 503 });
      const i = cursor ? Number(cursor) : 0;
      return { dids: s.pages[i] ?? [], cursor: i + 1 < s.pages.length ? String(i + 1) : undefined };
    },
  };
  return s;
}

const handles = { "e.example.com": E, "x.example.com": X };
const resolveHandle = async (h) => handles[h] ?? null;

function make({ files = null, follows = stubFollows(), clock = { t: 1_000_000 }, ...over } = {}) {
  const logs = [];
  const tiers = createTiers({
    files,
    ownerDid: OWNER,
    fetchFollowsPage: follows.fetchFollowsPage,
    resolveHandle,
    guestCeiling: 25,
    refreshMs: 60 * MIN,
    retryMs: 5 * MIN,
    signinRefreshGapMs: 5 * MIN,
    signinWaitMs: 50,
    maxPages: 10,
    overridesCheckMs: 15_000,
    handleTtlMs: 60 * MIN,
    now: () => clock.t,
    log: (level, msg, fields) => logs.push({ level, msg, fields }),
    ...over,
  });
  return { tiers, follows, clock, logs };
}

const tick = () => new Promise((r) => setImmediate(r));

// ---------------------------------------------------------------------------
console.log("tier resolution");
{
  const tf = tempFiles();
  const { tiers, follows, clock, logs } = make({ files: tf.files });
  check("owner is a friend with no list at all", tiers.tierOf(OWNER) === "friend");
  check("before any list, a stranger is a guest (fail safe)", tiers.tierOf(A) === "guest");
  await tiers.refresh();
  check("follow list read across pages", follows.calls === 2, follows.calls);
  check("followed accounts are friends", [A, B, C].every((d) => tiers.tierOf(d) === "friend"));
  check("unfollowed account is a guest", tiers.tierOf(D) === "guest");
  const cache = JSON.parse(fs.readFileSync(path.join(tf.dir, CACHE_FILE), "utf8"));
  check("cache file holds DIDs and a time only", Object.keys(cache).sort().join() === "dids,fetchedAt" && cache.dids.length === 3, cache);

  // friends.json overrides
  tf.write(
    OVERRIDES_FILE,
    JSON.stringify({ allow: [D, "@E.example.com", "nobody.example.com"], deny: [B, "f.example.com", OWNER] }),
  );
  tiers.checkOverrides(true);
  await tiers._resolveHandles();
  check("allow DID makes a friend", tiers.tierOf(D) === "friend");
  check("deny DID beats the follow list", tiers.tierOf(B) === "guest");
  check("allow handle resolves to its DID", tiers.tierOf(E) === "friend");
  check("allow handle is not trusted from a session's own claim", tiers.tierOf(X, "e.example.com") === "guest");
  follows.pages = [[A, B, F]];
  clock.t += 61 * MIN;
  tiers.tierOf(A); // due: kicks the background refresh
  await tick();
  await tick();
  check("hourly refresh ran in the background", follows.calls === 3, follows.calls);
  check("guest who becomes followed is a friend after the refresh, no re-sign-in", tiers.tierOf(F) === "friend");
  check("unfollowed account drops to guest after the refresh", tiers.tierOf(C) === "guest");
  check("deny handle (unresolved) still matches the signed-in handle", tiers.tierOf(F, "F.example.com") === "guest");
  check("owner can't be denied", tiers.tierOf(OWNER) === "friend");

  // A broken hand edit keeps the last good overrides and leaves the file alone.
  clock.t += 20_000;
  tf.write(OVERRIDES_FILE, '{"allow": [');
  tiers.checkOverrides(true);
  check("invalid friends.json keeps the previous overrides", tiers.tierOf(D) === "friend" && tiers.tierOf(B) === "guest");
  check("invalid friends.json is not renamed or rewritten", fs.readFileSync(path.join(tf.dir, OVERRIDES_FILE), "utf8") === '{"allow": [');
  check("the warning names no account", logs.every((l) => !JSON.stringify(l).includes("did:plc")), logs.at(-1));

  // Edits are picked up on the interval without a restart.
  tf.write(OVERRIDES_FILE, JSON.stringify({ allow: [], deny: [] }));
  clock.t += 16_000;
  check("removing an allow entry takes effect on the next check", tiers.tierOf(D) === "guest");
  fs.rmSync(path.join(tf.dir, OVERRIDES_FILE));
  clock.t += 16_000;
  check("deleting friends.json drops all overrides", tiers.tierOf(B) === "friend");

  // A second process on the same dir starts from the cache, without fetching.
  const f2 = stubFollows();
  f2.fail = true;
  const second = make({ files: tf.files, follows: f2, clock });
  check("cached list is loaded at start", second.tiers.tierOf(F) === "friend");
  await tick();
  await tick();
  check("…without fetching (cache still fresh)", f2.calls === 0);
  clock.t += 61 * MIN;
  second.tiers.tierOf(A);
  await tick();
  await tick();
  check("a failed refresh keeps the loaded list", f2.calls === 1 && second.tiers.tierOf(F) === "friend");
}

console.log("failed fetch");
{
  const follows = stubFollows();
  follows.fail = true;
  const { tiers, logs } = make({ follows });
  let threw = false;
  let ok;
  try {
    ok = await tiers.refresh();
  } catch {
    threw = true;
  }
  check("refresh failure doesn't throw", !threw && ok === false);
  check("no list + failed fetch: strangers are guests", tiers.tierOf(A) === "guest");
  check("…the owner is still a friend", tiers.tierOf(OWNER) === "friend");
  check("summary says there is no list", tiers.summary().friendList === "none", tiers.summary());
  check("failure logged without identifiers", logs.some((l) => l.level === "warn") && logs.every((l) => !JSON.stringify(l).includes("did:")));

  // With a cache, a failed refresh keeps it.
  const tf = tempFiles();
  const good = make({ files: tf.files });
  await good.tiers.refresh();
  const bad = stubFollows();
  bad.fail = true;
  const later = make({ files: tf.files, follows: bad, clock: { t: good.clock.t + 2 * 60 * MIN } });
  await later.tiers.refresh();
  check("failed refresh keeps the cached list", later.tiers.tierOf(A) === "friend");
  check("summary marks it stale", later.tiers.summary().friendList === "stale", later.tiers.summary());
  // A partial list (failure mid-pagination) never replaces the cache.
  const flaky = stubFollows();
  let n = 0;
  flaky.fetchFollowsPage = async (cursor) => {
    n++;
    if (cursor) throw new Error("page 2 failed");
    return { dids: [G], cursor: "1" };
  };
  const partial = make({ files: tf.files, follows: flaky, clock: { t: good.clock.t + 3 * 60 * MIN } });
  await partial.tiers.refresh();
  check("half-read list is discarded", n === 2 && partial.tiers.tierOf(G) === "guest" && partial.tiers.tierOf(A) === "friend");
}

console.log("sign-in refresh");
{
  const follows = stubFollows();
  const { tiers, clock } = make({ follows });
  await tiers.refresh();
  const before = follows.calls;
  follows.pages = [[A, G]];
  await tiers.refreshForSignIn(G);
  check("unknown sign-in triggers a refresh", follows.calls === before + 1 && tiers.tierOf(G) === "friend");
  await tiers.refreshForSignIn(X);
  check("a second unknown sign-in inside the gap does not refetch", follows.calls === before + 1);
  await tiers.refreshForSignIn(A);
  check("a friend's sign-in never refetches", follows.calls === before + 1);
  clock.t += 6 * MIN;
  follows.hang = true;
  const t0 = Date.now();
  await tiers.refreshForSignIn(D);
  const waited = Date.now() - t0;
  check("sign-in waits at most signinWaitMs for a hung API", waited < 1000, waited);
}

console.log("guest ceiling");
{
  const tf = tempFiles();
  const follows = stubFollows();
  follows.pages = [[A]];
  const { tiers } = make({ files: tf.files, follows, guestCeiling: 2 });
  await tiers.refresh();
  check("friend admitted", tiers.admitSignIn(A) === "friend");
  check("first guest admitted", tiers.admitSignIn(D) === "new");
  check("a place left: accepting new guests (Create an account)", tiers.acceptingNewGuests());
  check("second guest admitted", tiers.admitSignIn(E) === "new");
  check("full: not accepting new guests (Create an account)", !tiers.acceptingNewGuests());
  check("early check refuses a third", tiers.admission(F) === "refused");
  check("authoritative check refuses a third", tiers.admitSignIn(F) === "refused");
  check("refused guest is not recorded", tiers.summary().guestsSignedIn === 2, tiers.summary());
  check("returning guest is let in", tiers.admitSignIn(D) === "returning");
  check("owner always gets in", tiers.admitSignIn(OWNER) === "friend");
  check("friends don't count toward the ceiling", tiers.summary().guestsSignedIn === 2);
  const seen = JSON.parse(fs.readFileSync(path.join(tf.dir, SEEN_FILE), "utf8"));
  check("seen file holds DIDs and times only", Object.keys(seen).sort().join() === [OWNER, A, D, E].sort().join() && Object.values(seen).every((v) => typeof v === "number"), seen);
  // A guest becoming a friend frees a place.
  tf.write(OVERRIDES_FILE, JSON.stringify({ allow: [D] }));
  tiers.checkOverrides(true);
  check("guest promoted to friend frees a place", tiers.admitSignIn(F) === "new");
  // Persisted: a restart remembers who signed in.
  const again = make({ files: tf.files, follows, guestCeiling: 2 });
  await again.tiers.refresh();
  again.tiers.checkOverrides(true);
  check("after a restart, returning guests still get in", again.tiers.admitSignIn(E) === "returning");
  check("…and the ceiling still holds", again.tiers.admitSignIn(X) === "refused");
  // First run seeds from the appview's account list.
  const seeded = make({ files: tempFiles().files, follows, guestCeiling: 1, seedSeen: () => [D] });
  await seeded.tiers.refresh();
  check("existing accounts are seeded as signed in", seeded.tiers.admitSignIn(D) === "returning" && seeded.tiers.admitSignIn(E) === "refused");
  // Ceiling 0 with a failed list: only owner (and allow) can sign in.
  const closed = make({ guestCeiling: 0, follows: Object.assign(stubFollows(), { fail: true }) });
  await closed.tiers.refresh();
  check("ceiling 0: guests refused, owner admitted", closed.tiers.admitSignIn(A) === "refused" && closed.tiers.admitSignIn(OWNER) === "friend");
}

console.log("test accounts hold no guest place");
{
  const T1 = "did:plc:test1111";
  const T2 = "did:plc:test2222";
  const tf = tempFiles();
  const follows = stubFollows();
  follows.pages = [[A]];
  // Already signed in before the list existed: two guests, two test accounts.
  tf.write(SEEN_FILE, JSON.stringify({ [D]: 1, [E]: 2, [T1]: 3, [T2]: 4 }));
  const { tiers } = make({ files: tf.files, follows, guestCeiling: 3, testGuests: [T1, T2] });
  await tiers.refresh();
  const s0 = tiers.summary();
  check("stored test accounts are not counted", s0.guestsSignedIn === 2 && s0.testGuestsSignedIn === 2, s0);
  check("they are still guests", tiers.tierOf(T1) === "guest" && tiers.tierOf(T2) === "guest");
  check("and still returning guests", tiers.admitSignIn(T1) === "returning");
  check("a new guest takes the freed place", tiers.admitSignIn(F) === "new");
  check("the ceiling then holds for real guests", tiers.admitSignIn(G) === "refused" && tiers.summary().guestsSignedIn === 3, tiers.summary());
  // A test account never seen before gets in at a full ceiling, and stays uncounted.
  const fresh = make({ files: tempFiles().files, follows, guestCeiling: 1, testGuests: [T1] });
  await fresh.tiers.refresh();
  check("guest fills the only place", fresh.tiers.admitSignIn(D) === "new");
  check("early check lets a new test account in when full", fresh.tiers.admission(T1) === "new");
  check("authoritative check too, recorded", fresh.tiers.admitSignIn(T1) === "new" && fresh.tiers.admitSignIn(T1) === "returning");
  const s1 = fresh.tiers.summary();
  check("…without taking a place", s1.guestsSignedIn === 1 && s1.testGuestsSignedIn === 1 && fresh.tiers.admitSignIn(E) === "refused", s1);
  // A test account the owner follows is a friend, counted in neither.
  follows.pages = [[A, T1]];
  await fresh.tiers.refresh();
  check("a followed test account is a friend", fresh.tiers.tierOf(T1) === "friend" && fresh.tiers.summary().testGuestsSignedIn === 0);
  // Without the list (the default), nothing changes.
  const plain = make({ files: tempFiles().files, follows, guestCeiling: 1 });
  await plain.tiers.refresh();
  check("no test list: summary says 0", plain.tiers.summary().testGuestsSignedIn === 0);
}
{
  const { TEST_GUEST_DIDS } = await import("../src/lib/tiers/limits.ts");
  check(
    "limits.ts names the three test accounts",
    !process.env.TVLOG_TEST_GUEST_DIDS &&
      TEST_GUEST_DIDS.length === 3 &&
      ["did:plc:557ayvcmiuoh7atydfgnpkol", "did:plc:vgukuhhpsyf4d4kvhycxfomp", "did:plc:wwvjascsae2ceykkecsgnmeo"].every((d) => TEST_GUEST_DIDS.includes(d)),
    TEST_GUEST_DIDS,
  );
}

console.log("token bucket");
{
  const clock = { t: 0 };
  const b = createTokenBuckets({ capacity: 30, perMinute: 30, now: () => clock.t });
  let n = 0;
  while (b.take("g1")) n++;
  check("30 lookups in a burst, then refused", n === 30, n);
  check("retry-after is ~2s at 30/min", b.retryAfterMs("g1") === 2000, b.retryAfterMs("g1"));
  check("another guest has their own bucket", b.take("g2"));
  clock.t += 1999;
  check("not yet refilled", !b.take("g1"));
  clock.t += 1;
  check("one token back after 2s", b.take("g1") && !b.take("g1"));
  clock.t += 10 * MIN;
  let m = 0;
  while (b.take("g1")) m++;
  check("refill caps at capacity", m === 30, m);
  clock.t += 10 * MIN;
  b.retryAfterMs("g1");
  b.retryAfterMs("g2");
  check("full buckets are dropped from memory", b.size() === 0, b.size());
}

console.log("guest import queue");
{
  const q = createImportQueue({ guestSlots: 1 });
  const log = [];
  const gate = () => {
    let release;
    const p = new Promise((r) => (release = r));
    return { p, release };
  };
  const runs = {};
  const submit = (id, tier) => {
    runs[id] = gate();
    return q.submit({
      id,
      tier,
      run: () => {
        log.push(`start ${id}`);
        return runs[id].p.then(() => log.push(`end ${id}`));
      },
    });
  };
  check("first guest starts", submit("g1", "guest") === "started");
  check("second guest queues behind it", submit("g2", "guest") === "queued" && q.position("g2") === 0);
  check("third guest queues behind both", submit("g3", "guest") === "queued" && q.position("g3") === 1);
  check("friend starts at once while a guest runs", submit("f1", "friend") === "started");
  check("another friend also starts at once", submit("f2", "friend") === "started");
  check("stats", JSON.stringify(q.stats()) === JSON.stringify({ guestsRunning: 1, friendsRunning: 2, queued: 2 }), q.stats());
  runs.f1.release();
  await tick();
  await tick();
  check("a friend finishing doesn't start a guest", !log.includes("start g2"));
  runs.g1.release();
  await tick();
  await tick();
  check("guest finishing starts the next guest", log.includes("start g2") && q.position("g3") === 0, log);
  check("only one guest runs at a time", !log.includes("start g3"));
  // A failing run frees its slot too.
  runs.g2.p = undefined;
  q.submit({ id: "g4", tier: "guest", run: () => Promise.reject(new Error("x")) });
  check("queued in order", q.position("g4") === 1);
  runs.g2.release();
  await tick();
  await tick();
  await tick();
  check("g3 runs after g2", log.includes("start g3"));
  runs.g3.release();
  for (let i = 0; i < 6; i++) await tick();
  check("a failed guest run frees the slot", q.stats().guestsRunning === 0 && q.stats().queued === 0, q.stats());
  check("cancel drops a queued run", (() => {
    submit("g5", "guest");
    submit("g6", "guest");
    return q.cancel("g6") && q.position("g6") === null;
  })());
  runs.g5.release();
  runs.f2.release();
}

console.log("TMDB cache admit hook");
{
  let t = 1_000_000;
  const calls = [];
  let admitCalls = 0;
  let allow = true;
  const memStore = () => {
    const rows = new Map();
    return {
      get: (k) => rows.get(k) ?? null,
      put: (k, json, fetchedAt) => rows.set(k, { json, fetchedAt }),
      touch: () => {},
      pruneFetchedBefore: () => 0,
      evictLru: () => 0,
      totals: () => ({ rows: rows.size, bytes: 0 }),
      close: () => {},
    };
  };
  let release;
  const cache = createTmdbCache({
    store: memStore(),
    now: () => t,
    log: () => {},
    fetchRaw: async (p) => {
      calls.push(p);
      if (p === "/tv/9") await new Promise((r) => (release = r));
      return { id: p };
    },
    admit: async () => {
      admitCalls++;
      if (!allow) throw Object.assign(new Error("slow down"), { name: "TmdbError", status: 429 });
    },
  });
  const map = new Map();
  const get = (id) => cache.memo(map, id, `/tv/${id}`, (r) => r);
  await get(1);
  check("a miss asks admit once", admitCalls === 1 && calls.length === 1);
  await get(1);
  check("a hit never asks admit", admitCalls === 1);
  allow = false;
  let err;
  try {
    await get(2);
  } catch (e) {
    err = e;
  }
  check("refused miss with no copy throws the 429", err?.status === 429 && calls.length === 1);
  allow = true;
  await get(3);
  check("a refusal doesn't open the circuit for others", calls.includes("/tv/3"));
  // An expired copy plus a refusal: the old copy is served, TMDB not called.
  t += 30 * 24 * 3600_000 - 1000;
  const map2 = new Map();
  allow = false;
  const before = calls.length;
  const v = await cache.memo(map2, 1, "/tv/1", (r) => r);
  check("refused miss with an old copy serves it", v?.id === "/tv/1" && calls.length === before);
  allow = true;
  // Joining a fetch already in flight is free.
  const p1 = get(9);
  await tick();
  const n = admitCalls;
  const map3 = new Map();
  const p2 = cache.memo(map3, 9, "/tv/9", (r) => r);
  await tick();
  check("joining an in-flight fetch doesn't ask admit", admitCalls === n);
  release();
  await Promise.all([p1, p2]);
  check("stats count refusals", cache.stats().notAdmitted >= 2, cache.stats());
  check("circuit constant still exported", CIRCUIT_OPEN_MS > 0);
}

fs.rmSync(tmpRoot, { recursive: true, force: true });
if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall tier checks passed");
