/**
 * Checks the backfill's chunked stage commit (src/lib/appview/recordsStore.ts
 * commitStageChunked) against the one-transaction commitStage: the same
 * rows, counts and account markers for the same stage; a live write made
 * between two chunks (its key added to `skip` then, as the service does)
 * kept as the live write put it, whether its row was in an earlier or a
 * later chunk; a record gone from the PDS deleted, unless a live write
 * touched it; a first backfill not marked complete (so not read) until the
 * last chunk; every transaction bounded by the chunk size; and an unchanged
 * re-read that parses no staged JSON.
 *
 * In-memory SQLite, no network. Run with `node scripts/chunked-commit-check.ts`.
 */
import { WATCH, LIST_ITEM } from "../src/lib/appview/derive.ts";
import { openStore } from "../src/lib/appview/store.ts";
import { COMMIT_CHUNK } from "../src/lib/appview/recordsStore.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const DID = "did:plc:chunkcheck000000000000";
type Staged = { collection: string; rkey: string; cid: string; source: "repo"; value: Record<string, unknown> };

function watch(i: number, v = 1): Staged {
  return {
    collection: WATCH,
    rkey: "3k" + i.toString(36).padStart(8, "0"),
    cid: `c${i}-v${v}`,
    source: "repo",
    value: { tmdbId: String(1000 + (i % 7)), mediaType: "tv", season: 1 + (i % 3), episode: 1 + (i % 11), watchedAt: new Date(Date.UTC(2025, 0, 1) + i * 3_600_000).toISOString(), tags: i % 5 === 0 ? ["rewatch"] : [], ...(v > 1 ? { note: `edit ${v}` } : {}) },
  };
}
function item(i: number): Staged {
  return { collection: LIST_ITEM, rkey: String(2000 + i), cid: `li${i}`, source: "repo", value: { identifiers: { tmdbId: String(2000 + i) }, creativeWorkType: "tv_show", listType: "tv_show_watchlist", addedAt: "2026-01-01T00:00:00Z" } };
}

function fresh() {
  const s = openStore(":memory:");
  s.upsertAccount({ did: DID, handle: "c.test", pds: "https://pds.test", routing: "public", diarySpace: null, watchlistSpace: null });
  return s;
}
function stage(s: ReturnType<typeof fresh>, rows: Staged[]) {
  s.clearStage(DID);
  for (let i = 0; i < rows.length; i += 100) s.stagePage(DID, rows.slice(i, i + 100));
}
function snapshot(s: ReturnType<typeof fresh>) {
  return {
    watches: s.recordKeys(DID, WATCH).map((r) => `${r.rkey}@${r.cid}`).join(),
    items: s.recordKeys(DID, LIST_ITEM).map((r) => `${r.rkey}@${r.cid}`).join(),
    derived: JSON.stringify(s.derivedCounts(DID)),
    notes: s.notes(DID, 1003).length,
  };
}
const stats = { pages: 3, ms: 10, at: 1_800_000_000_000 };
const COLS = [WATCH, LIST_ITEM];

console.log("chunked commit: the same result as one transaction");
{
  const initial = [...Array.from({ length: 1200 }, (_, i) => watch(i)), ...Array.from({ length: 30 }, (_, i) => item(i))];
  // The PDS later: some edited, some gone, some new.
  const later = [
    ...Array.from({ length: 1200 }, (_, i) => i).filter((i) => i % 13 !== 0).map((i) => (i % 9 === 0 ? watch(i, 2) : watch(i))),
    ...Array.from({ length: 50 }, (_, i) => watch(5000 + i)),
    ...Array.from({ length: 30 }, (_, i) => i).filter((i) => i % 4 !== 0).map(item),
  ];
  const a = fresh();
  const b = fresh();
  stage(a, initial);
  const ca1 = a.commitStage(DID, COLS, new Set(), stats);
  stage(b, initial);
  let pauses = 0;
  let midState: string | null = "unset";
  const cb1 = await b.commitStageChunked(DID, COLS, new Set(), stats, {
    chunk: 97,
    pause: async () => {
      pauses++;
      if (pauses === 3) midState = b.getAccount(DID)?.backfillCompletedAt === null ? "not complete" : "complete";
    },
  });
  check("first backfill: same counts", JSON.stringify(ca1) === JSON.stringify(cb1), { ca1, cb1 });
  check("first backfill: same rows", JSON.stringify(snapshot(a)) === JSON.stringify(snapshot(b)));
  check("first backfill: ran in many transactions", pauses >= Math.ceil(1230 / 97), pauses);
  check("first backfill: not complete (not read) part-way", midState === "not complete", midState);
  check("first backfill: complete at the end", b.getAccount(DID)?.backfillState === "complete" && b.getAccount(DID)?.backfillCompletedAt === stats.at);

  stage(a, later);
  const ca2 = a.commitStage(DID, COLS, new Set(), stats);
  stage(b, later);
  const cb2 = await b.commitStageChunked(DID, COLS, new Set(), stats, { chunk: 64, pause: async () => {} });
  check("re-read: same counts (edits, deletes, new)", JSON.stringify(ca2) === JSON.stringify(cb2) && ca2.deleted > 0 && ca2.updated > 0 && ca2.inserted === 50, { ca2, cb2 });
  check("re-read: same rows", JSON.stringify(snapshot(a)) === JSON.stringify(snapshot(b)), { a: snapshot(a).derived, b: snapshot(b).derived });
  check("re-read: edited notes derived", snapshot(b).notes > 0);
}

console.log("chunked commit: live writes between chunks");
{
  const s = fresh();
  const rows = Array.from({ length: 600 }, (_, i) => watch(i));
  stage(s, rows);
  await s.commitStageChunked(DID, [WATCH], new Set(), stats, { chunk: 1000, pause: async () => {} });
  // Re-read: everything edited to v2, record 599 gone from the PDS.
  stage(s, rows.slice(0, 599).map((r, i) => watch(i, 2)));
  const skip = new Set<string>();
  const early = watch(3, 7); // in the first chunk: committed before the live write
  const late = watch(550, 7); // in a later chunk: must be left as the live write put it
  const gone = watch(599, 7); // not staged (gone on the PDS) but written live: keep it
  const fresh600 = watch(600, 7); // new live record, not staged: keep it
  let pauses = 0;
  const res = await s.commitStageChunked(DID, [WATCH], skip, stats, {
    chunk: 100,
    pause: async () => {
      if (++pauses !== 2) return;
      for (const w of [early, late, gone, fresh600]) {
        s.applyUpsert(DID, w.collection, w.rkey, w.cid, w.source, w.value);
        skip.add(`${w.collection}/${w.rkey}`); // what service.ts markTouched does
      }
    },
  });
  const cid = (r: Staged) => s.recordKeys(DID, WATCH).find((x) => x.rkey === r.rkey)?.cid;
  check("live write on an already-committed row survives", cid(early) === early.cid, cid(early));
  check("live write on a later chunk's row is not overwritten", cid(late) === late.cid, cid(late));
  check("a live-touched record gone from the stage is not deleted", cid(gone) === gone.cid, cid(gone));
  check("a new live record is not deleted", cid(fresh600) === fresh600.cid, cid(fresh600));
  check("the rest re-read to v2", cid(watch(10)) === watch(10, 2).cid && cid(watch(500)) === watch(500, 2).cid);
  check("counts: late row skipped, nothing deleted", res.deleted === 0 && res.updated === 598, res);
}

console.log("chunked commit: bounded transactions, unchanged rows not parsed");
{
  const s = fresh();
  const rows = Array.from({ length: 3 * COMMIT_CHUNK + 10 }, (_, i) => watch(i));
  stage(s, rows);
  let longest = 0;
  let t = performance.now();
  await s.commitStageChunked(DID, [WATCH], new Set(), stats, {
    pause: async () => {
      longest = Math.max(longest, performance.now() - t);
      await new Promise((r) => setImmediate(r));
      t = performance.now();
    },
  });
  check(`default chunk (${COMMIT_CHUNK}): each step well under the one-transaction time`, longest < 100, longest);
  stage(s, rows);
  const realParse = JSON.parse;
  let parses = 0;
  JSON.parse = ((...a: Parameters<typeof JSON.parse>) => {
    parses++;
    return realParse(...a);
  }) as typeof JSON.parse;
  let res;
  try {
    res = await s.commitStageChunked(DID, [WATCH], new Set(), stats, { pause: async () => {} });
  } finally {
    JSON.parse = realParse;
  }
  check("an unchanged re-read parses no staged JSON", parses === 0 && res.unchanged === rows.length, { parses, res });
  check("one-transaction form agrees", (() => {
    stage(s, rows);
    const r = s.commitStage(DID, [WATCH], new Set(), stats);
    return r.unchanged === rows.length && r.deleted === 0;
  })());
}

if (failures) {
  console.log(`\n${failures} chunked-commit check(s) FAILED`);
  process.exit(1);
}
console.log("\nall chunked-commit checks passed");
