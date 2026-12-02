/**
 * Standalone checks for the 2026-12-01 lexicon-rename migration
 * (src/lib/atproto/lexiconMigration.ts) and the appview's purge of the old
 * collections (store.purgeRenamed). No test framework and NO network: every
 * PDS call goes to an in-memory fake agent. Run with
 * `node scripts/lexicon-migration-check.ts` (Node >= 22.18). Exits non-zero on
 * any failed check.
 */
import fs from "node:fs";
import {
  NEW_DIARY_SPACE_TYPE,
  NEW_WATCH,
  NEW_WATCHLIST_ITEM,
  INTERIM_WATCH,
  OLD_WATCH,
  OLD_WATCHLIST_ITEM,
  RENAMED_COLLECTIONS,
  migrateAccount,
  planPublicMove,
} from "../src/lib/atproto/lexiconMigration.ts";
import { formatSpaceUri } from "../src/lib/atproto/space-uri.ts";
import { PUBLIC_REPO } from "../src/lib/atproto/write.ts";
import { WATCH, WATCHLIST_ITEM } from "../src/lib/appview/derive.ts";
import { openStore } from "../src/lib/appview/store.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const src = (p: string) => fs.readFileSync(new URL(p, import.meta.url), "utf8");

console.log("names match the app's");
const recordsSrc = src("../src/lib/atproto/records.ts");
check("NEW_WATCH = records.ts WATCH_COLLECTION", recordsSrc.includes(`WATCH_COLLECTION = "${NEW_WATCH}"`));
check(
  "NEW_WATCHLIST_ITEM = records.ts WATCHLIST_ITEM_COLLECTION",
  recordsSrc.includes(`WATCHLIST_ITEM_COLLECTION = "${NEW_WATCHLIST_ITEM}"`),
);
check("NEW_DIARY_SPACE_TYPE = spaces.ts DIARY_SPACE", src("../src/lib/atproto/spaces.ts").includes(`type: "${NEW_DIARY_SPACE_TYPE}"`));
check("appview WATCH / WATCHLIST_ITEM are the new names", WATCH === NEW_WATCH && WATCHLIST_ITEM === NEW_WATCHLIST_ITEM);

console.log("planPublicMove (pure)");
{
  const old = Array.from({ length: 5 }, (_, i) => ({ rkey: `3k${i}`, value: { $type: OLD_WATCH, tmdbId: String(i) } }));
  const src1 = [{ collection: OLD_WATCH, records: old }];
  const batches = planPublicMove(src1, new Set(["3k1"]), 4);
  const flat = batches.flat();
  check("pairs never split (batches of <= 4 ops)", batches.every((b) => b.length <= 4) && batches.length === 3, batches.map((b) => b.length));
  check("already-moved rkey -> delete only", flat.filter((w) => w.rkey === "3k1").map((w) => w.op).join() === "delete");
  const c0 = flat.find((w) => w.op === "create" && w.rkey === "3k0");
  check(
    "create keeps rkey + value, $type renamed",
    c0?.op === "create" && c0.collection === NEW_WATCH && c0.value.$type === NEW_WATCH && c0.value.tmdbId === "0",
  );
  check("every old rkey deleted once", flat.filter((w) => w.op === "delete" && w.collection === OLD_WATCH).length === 5);
  check(
    "each delete in the same batch as its create",
    batches.every((b) => b.filter((w) => w.op === "create").every((c) => b.some((d) => d.op === "delete" && d.rkey === c.rkey))),
  );
  check("nothing old -> no batches", planPublicMove([], new Set()).length === 0);

  // Same rkey under both old names: one create (interim value wins), both deletes, one batch.
  const both = planPublicMove(
    [
      { collection: INTERIM_WATCH, records: [{ rkey: "3b0", value: { $type: INTERIM_WATCH, note: "interim" } }] },
      { collection: OLD_WATCH, records: [{ rkey: "3a0", value: {} }, { rkey: "3b0", value: { $type: OLD_WATCH, note: "old" } }] },
    ],
    new Set(),
    3,
  );
  const b0 = both.find((b) => b.some((w) => w.rkey === "3b0")) ?? [];
  check(
    "rkey in both sources -> 1 create + 2 deletes in one batch",
    b0.filter((w) => w.rkey === "3b0").map((w) => `${w.op}:${w.collection}`).join() ===
      `create:${NEW_WATCH},delete:${INTERIM_WATCH},delete:${OLD_WATCH}`,
    both,
  );
  const cb = b0.find((w) => w.op === "create");
  check("both -> the interim value is carried", cb?.op === "create" && cb.value.note === "interim");
  check("a 3-op group isn't split (max 3 ops)", both.length === 2 && both.every((b) => b.length <= 3), both.map((b) => b.length));
}

// --- fake PDS ---------------------------------------------------------------

type Rec = Record<string, unknown>;
// key: `${space ?? "repo"}|${collection}` -> rkey -> value
function fakePds(opts: { failApplyOnce?: boolean; forbidSpace?: string } = {}) {
  const data = new Map<string, Map<string, Rec>>();
  const coll = (scope: string, c: string) => {
    const k = `${scope}|${c}`;
    if (!data.has(k)) data.set(k, new Map());
    return data.get(k)!;
  };
  const spaces = new Set<string>();
  let failNext = !!opts.failApplyOnce;
  const calls = { apply: 0 };
  const list = (scope: string, p: { collection: string; limit?: number; cursor?: string }) => {
    const all = [...coll(scope, p.collection).entries()].sort(([a], [b]) => a.localeCompare(b));
    const start = p.cursor ? all.findIndex(([k]) => k > p.cursor!) : 0;
    const page = start < 0 ? [] : all.slice(start, start + (p.limit ?? 50));
    const next = start >= 0 && start + page.length < all.length ? page[page.length - 1][0] : undefined;
    return { page, next };
  };
  type W = { $type: string; collection: string; rkey: string; value?: Rec };
  // Atomic, like a repo commit: validate everything first, then apply.
  const apply = (scope: string, writes: W[]) => {
    calls.apply++;
    if (failNext) {
      failNext = false;
      throw Object.assign(new Error("boom"), { status: 500 });
    }
    for (const w of writes) {
      const exists = coll(scope, w.collection).has(w.rkey);
      if (w.$type.endsWith("#create") && exists) throw new Error("RecordAlreadyExists");
      if (w.$type.endsWith("#delete") && !exists) throw new Error("RecordNotFound");
    }
    for (const w of writes) {
      if (w.$type.endsWith("#create")) coll(scope, w.collection).set(w.rkey, w.value!);
      else coll(scope, w.collection).delete(w.rkey);
    }
    return { data: { results: writes.map((w) => (w.$type.endsWith("#create") ? { uri: `at://x/${w.collection}/${w.rkey}`, cid: "c" } : {})) } };
  };
  const checkSpace = (space: string) => {
    if (opts.forbidSpace && space === opts.forbidSpace) throw Object.assign(new Error("Bad token scope"), { status: 403 });
    if (!spaces.has(space)) throw Object.assign(new Error("Space not found"), { status: 400, error: "SpaceNotFound" });
  };
  const agent = {
    com: {
      atproto: {
        repo: {
          listRecords: async (p: { repo: string; collection: string; limit?: number; cursor?: string }) => {
            const { page, next } = list("repo", p);
            return { data: { records: page.map(([rkey, value]) => ({ uri: `at://${p.repo}/${p.collection}/${rkey}`, cid: "c", value })), cursor: next } };
          },
          applyWrites: async (p: { writes: W[] }) => apply("repo", p.writes),
        },
        space: {
          listRecords: async (p: { space: string; repo: string; collection: string; limit?: number; cursor?: string }) => {
            checkSpace(p.space);
            const { page, next } = list(p.space, p);
            return { data: { records: page.map(([rkey, value]) => ({ collection: p.collection, rkey, cid: "c", value })), cursor: next } };
          },
          applyWrites: async (p: { space: string; writes: W[] }) => {
            checkSpace(p.space);
            return apply(p.space, p.writes);
          },
        },
      },
    },
  };
  return { agent: agent as never, coll, spaces, calls };
}

const DID = "did:plc:migrate";
const oldValue = (i: number): Rec => ({ $type: OLD_WATCH, tmdbId: String(100 + i), mediaType: "tv", watchedAt: "2026-01-01T00:00:00Z" });

const interimValue = (i: number): Rec => ({ ...oldValue(i), $type: INTERIM_WATCH });

console.log("public repo migration (fake agent): only computer.sims.log.watch, failure + resume");
{
  const pds = fakePds({ failApplyOnce: true });
  for (let i = 0; i < 250; i++) pds.coll("repo", OLD_WATCH).set(`3r${String(i).padStart(3, "0")}`, oldValue(i));
  // An earlier interrupted run already wrote this one.
  pds.coll("repo", NEW_WATCH).set("3r007", { ...oldValue(7), $type: NEW_WATCH });
  let threw = false;
  try {
    await migrateAccount(pds.agent, DID, PUBLIC_REPO);
  } catch {
    threw = true;
  }
  check("a failed batch throws (caller retries later)", threw);
  check("failed batch left old records in place", pds.coll("repo", OLD_WATCH).size === 250);
  const r = await migrateAccount(pds.agent, DID, PUBLIC_REPO);
  check("re-run completes", r.status === "done" && r.where === "repo" && r.moved === 249 && r.alreadyMoved === 1, r);
  check("old collection empty", pds.coll("repo", OLD_WATCH).size === 0);
  check("new collection has every rkey", pds.coll("repo", NEW_WATCH).size === 250);
  const v = pds.coll("repo", NEW_WATCH).get("3r042");
  check("value kept, $type renamed", v?.$type === NEW_WATCH && v?.tmdbId === "142" && v?.watchedAt === "2026-01-01T00:00:00Z");
  const before = pds.calls.apply;
  const again = await migrateAccount(pds.agent, DID, PUBLIC_REPO);
  check("third run: nothing to do, no writes", again.status === "done" && again.moved === 0 && pds.calls.apply === before, again);
}

console.log("public repo migration: only at.stim.tv.watch (accounts done by the first cut)");
{
  const pds = fakePds();
  for (let i = 0; i < 3; i++) pds.coll("repo", INTERIM_WATCH).set(`3i${i}`, interimValue(i));
  const r = await migrateAccount(pds.agent, DID, PUBLIC_REPO);
  check("moved all", r.status === "done" && r.moved === 3 && r.alreadyMoved === 0, r);
  check("interim collection empty", pds.coll("repo", INTERIM_WATCH).size === 0);
  check("renamed into at.stim.tv.log", pds.coll("repo", NEW_WATCH).size === 3 && pds.coll("repo", NEW_WATCH).get("3i1")?.$type === NEW_WATCH);
}

console.log("public repo migration: both old names, overlap + partial resume");
{
  const pds = fakePds({ failApplyOnce: true });
  // 150 old-only, 150 interim-only, 20 rkeys in both, 5 already in the new
  // collection (with their interim copy still there).
  for (let i = 0; i < 150; i++) pds.coll("repo", OLD_WATCH).set(`3o${String(i).padStart(3, "0")}`, oldValue(i));
  for (let i = 0; i < 150; i++) pds.coll("repo", INTERIM_WATCH).set(`3n${String(i).padStart(3, "0")}`, interimValue(i));
  for (let i = 0; i < 20; i++) {
    const k = `3d${String(i).padStart(3, "0")}`;
    pds.coll("repo", OLD_WATCH).set(k, oldValue(i));
    pds.coll("repo", INTERIM_WATCH).set(k, { ...interimValue(i), note: "edited" });
  }
  for (let i = 0; i < 5; i++) pds.coll("repo", NEW_WATCH).set(`3n${String(i).padStart(3, "0")}`, { ...interimValue(i), $type: NEW_WATCH });
  let threw = false;
  try {
    await migrateAccount(pds.agent, DID, PUBLIC_REPO);
  } catch {
    threw = true;
  }
  check("first batch fails, nothing changed", threw && pds.coll("repo", OLD_WATCH).size === 170 && pds.coll("repo", INTERIM_WATCH).size === 170);
  // Simulate a run that died after some commits: move 3o000..3o009 by hand.
  for (let i = 0; i < 10; i++) {
    const k = `3o${String(i).padStart(3, "0")}`;
    pds.coll("repo", NEW_WATCH).set(k, { ...pds.coll("repo", OLD_WATCH).get(k)!, $type: NEW_WATCH });
    pds.coll("repo", OLD_WATCH).delete(k);
  }
  const r = await migrateAccount(pds.agent, DID, PUBLIC_REPO);
  check("resume completes", r.status === "done" && r.moved === 160 + 145 && r.alreadyMoved === 5, r);
  check("both old collections empty", pds.coll("repo", OLD_WATCH).size === 0 && pds.coll("repo", INTERIM_WATCH).size === 0);
  check("every rkey once in at.stim.tv.log", pds.coll("repo", NEW_WATCH).size === 320);
  check("overlap kept the interim value", pds.coll("repo", NEW_WATCH).get("3d004")?.note === "edited");
  const before = pds.calls.apply;
  const again = await migrateAccount(pds.agent, DID, PUBLIC_REPO);
  check("re-run: nothing to do", again.status === "done" && again.moved === 0 && pds.calls.apply === before, again);
}

console.log("diary space (fake agent)");
{
  const oldSpace = formatSpaceUri({ authority: DID, type: "computer.sims.log.diary", skey: "diary" });
  const newSpace = formatSpaceUri({ authority: DID, type: NEW_DIARY_SPACE_TYPE, skey: "diary" });
  const dest = { kind: "space" as const, spaceUri: newSpace };

  const none = fakePds();
  const r0 = await migrateAccount(none.agent, DID, dest, { ensureDiarySpace: async () => { none.spaces.add(newSpace); return newSpace; } });
  check("no old space -> done, nothing copied", r0.status === "done" && r0.moved === 0, r0);

  const forbidden = fakePds({ forbidSpace: oldSpace });
  const rf = await migrateAccount(forbidden.agent, DID, dest);
  check("old space not readable by this token -> deferred", rf.status === "deferred", rf);

  const forbiddenInterim = fakePds({ forbidSpace: oldSpace });
  forbiddenInterim.spaces.add(newSpace);
  forbiddenInterim.coll(newSpace, INTERIM_WATCH).set("3q0", interimValue(0));
  const rfi = await migrateAccount(forbiddenInterim.agent, DID, dest);
  check(
    "old space unreadable: interim records still moved, result deferred",
    rfi.status === "deferred" && forbiddenInterim.coll(newSpace, NEW_WATCH).has("3q0") && forbiddenInterim.coll(newSpace, INTERIM_WATCH).size === 0,
    rfi,
  );

  const pds = fakePds();
  pds.spaces.add(oldSpace);
  for (let i = 0; i < 5; i++) pds.coll(oldSpace, OLD_WATCH).set(`3s${i}`, oldValue(i));
  // The first cut copied some into the new space as at.stim.tv.watch (3s0, 3s1)
  // and logged a new one there (3t9); 3s2 was already moved to at.stim.tv.log.
  pds.spaces.add(newSpace);
  pds.coll(newSpace, INTERIM_WATCH).set("3s0", interimValue(0));
  pds.coll(newSpace, INTERIM_WATCH).set("3s1", { ...interimValue(1), note: "edited" });
  pds.coll(newSpace, INTERIM_WATCH).set("3t9", interimValue(9));
  pds.coll(newSpace, NEW_WATCH).set("3s2", { ...oldValue(2), $type: NEW_WATCH });
  let ensured = 0;
  const ensure = async () => {
    ensured++;
    pds.spaces.add(newSpace);
    return newSpace;
  };
  const r = await migrateAccount(pds.agent, DID, dest, { ensureDiarySpace: ensure });
  check("creates the missing ones", r.status === "done" && r.where === "space" && r.moved === 5 && r.alreadyMoved === 1, r);
  check("new space ensured", ensured === 1);
  check("old-typed space untouched", pds.coll(oldSpace, OLD_WATCH).size === 5);
  check("interim copies deleted from the new space", pds.coll(newSpace, INTERIM_WATCH).size === 0);
  check(
    "new space has all, renamed",
    pds.coll(newSpace, NEW_WATCH).size === 6 && [...pds.coll(newSpace, NEW_WATCH).values()].every((v) => v.$type === NEW_WATCH),
  );
  check("interim value wins over the old space's", pds.coll(newSpace, NEW_WATCH).get("3s1")?.note === "edited");
  const again = await migrateAccount(pds.agent, DID, dest, { ensureDiarySpace: ensure });
  check("re-run copies nothing", again.status === "done" && again.moved === 0 && again.alreadyMoved === 5, again);

  // A create batch that fails leaves the interim copies in place.
  const failing = fakePds({ failApplyOnce: true });
  failing.spaces.add(newSpace);
  failing.coll(newSpace, INTERIM_WATCH).set("3f0", interimValue(0));
  let threw = false;
  try {
    await migrateAccount(failing.agent, DID, dest);
  } catch {
    threw = true;
  }
  check("failed create: throws, interim record not deleted", threw && failing.coll(newSpace, INTERIM_WATCH).has("3f0") && failing.coll(newSpace, NEW_WATCH).size === 0);
  const rr = await migrateAccount(failing.agent, DID, dest);
  check("then a re-run moves it", rr.status === "done" && failing.coll(newSpace, NEW_WATCH).has("3f0") && failing.coll(newSpace, INTERIM_WATCH).size === 0, rr);
}

console.log("store: purgeRenamed + migration marks");
{
  const s = openStore(":memory:");
  const A = "did:plc:a";
  const B = "did:plc:b";
  const w = (did: string, c: string, rkey: string) =>
    s.applyUpsert(did, c, rkey, `c-${rkey}`, "repo", { mediaType: "tv", tmdbId: "1", season: 1, episode: 1, watchedAt: "2026-01-01T00:00:00Z" });
  // Rows indexed before the rename: old-named records (their derived rows were
  // written when the old name was the app's WATCH; simulate with the new name).
  w(A, WATCH, "3x1");
  w(A, WATCH, "3x2");
  s.applyUpsert(A, OLD_WATCH, "3x1", "c-old1", "repo", {});
  s.applyUpsert(A, OLD_WATCH, "3x3", "c-old3", "repo", {});
  s.applyUpsert(A, INTERIM_WATCH, "3x2", "c-int2", "repo", {});
  s.applyUpsert(A, OLD_WATCHLIST_ITEM, "tmdb-1", "c-wl", "space", {});
  w(B, WATCH, "3y1");
  s.applyUpsert(B, OLD_WATCH, "3y9", "c-b", "repo", {});
  const n = s.purgeRenamed(A, RENAMED_COLLECTIONS);
  check("purged the account's old records only (both old diary names + watchlistItem)", n === 4, n);
  check("new-collection rows + their derived rows kept", s.derivedCounts(A).watches === 2, s.derivedCounts(A));
  check("other account untouched", s.purgeRenamed(B, {}) === 0 && s.derivedCounts(B).watches === 1);
  check("purge is idempotent", s.purgeRenamed(A, RENAMED_COLLECTIONS) === 0);
  check("not marked before", s.migrationCompletedAt(A, "m") === null);
  s.markMigrationDone(A, "m", 123, "{}");
  s.markMigrationDone(A, "m", 456, "{}");
  check("mark is per account, upserts", s.migrationCompletedAt(A, "m") === 456 && s.migrationCompletedAt(B, "m") === null);
  s.close();
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
