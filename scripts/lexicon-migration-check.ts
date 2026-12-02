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
  const batches = planPublicMove(old, new Set(["3k1"]), 4);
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

console.log("public repo migration (fake agent)");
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

console.log("diary space copy (fake agent)");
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

  const pds = fakePds();
  pds.spaces.add(oldSpace);
  for (let i = 0; i < 5; i++) pds.coll(oldSpace, OLD_WATCH).set(`3s${i}`, oldValue(i));
  pds.coll(newSpace, NEW_WATCH).set("3s2", { ...oldValue(2), $type: NEW_WATCH });
  let ensured = 0;
  const ensure = async () => {
    ensured++;
    pds.spaces.add(newSpace);
    return newSpace;
  };
  const r = await migrateAccount(pds.agent, DID, dest, { ensureDiarySpace: ensure });
  check("copies the missing ones", r.status === "done" && r.where === "space" && r.moved === 4 && r.alreadyMoved === 1, r);
  check("new space ensured", ensured === 1);
  check("old space untouched", pds.coll(oldSpace, OLD_WATCH).size === 5);
  check("new space has all, renamed", pds.coll(newSpace, NEW_WATCH).size === 5 && pds.coll(newSpace, NEW_WATCH).get("3s4")?.$type === NEW_WATCH);
  const again = await migrateAccount(pds.agent, DID, dest, { ensureDiarySpace: ensure });
  check("re-run copies nothing", again.status === "done" && again.moved === 0 && again.alreadyMoved === 5, again);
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
  s.applyUpsert(A, OLD_WATCHLIST_ITEM, "tmdb-1", "c-wl", "space", {});
  w(B, WATCH, "3y1");
  s.applyUpsert(B, OLD_WATCH, "3y9", "c-b", "repo", {});
  const n = s.purgeRenamed(A, RENAMED_COLLECTIONS);
  check("purged the account's old records only", n === 3, n);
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
