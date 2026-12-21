/**
 * Offline checks for "Remove from Next up" (the home's hold menu; the shelf
 * item's optional `nextUpHiddenAt`, at.stim.tv.listItem):
 *  - the record write: setNextUpHidden puts the same record back at the
 *    same key with only `nextUpHiddenAt` added (or dropped), every other
 *    field kept; no write when nothing changes; nothing for a show with no
 *    shelf item; the lexicon declares the field, optional;
 *  - the index: the write-through stores it, and the index reader's Next up
 *    inputs (watchingInputsFromIndex) see the show as hidden at once;
 *  - what clears it: logging an episode (upsertListItemWithHistory rebuilds
 *    the item), moving the show onto the watchlist; what keeps it: taking it
 *    off the watchlist back to Currently Watching;
 *  - Next up itself (watchingFrom, TMDB stubbed): a removed show is never a
 *    card, a watchlist bump or floor padding, and the floor of four pads
 *    from the rest.
 * No network, no accounts: an in-memory PDS behind a fake agent. Run: node
 * scripts/nextup-hidden-check.ts (Node >= 22.18). Exits non-zero on any failure.
 */
import "./app-loader.ts";
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const DID = "did:plc:nextuphiddencheck";
const LIST = "at.stim.tv.list";
const ITEM = "at.stim.tv.listItem";
const listUri = (rkey: string) => `at://${DID}/${LIST}/${rkey}`;

const data = new Map<string, Map<string, Record<string, unknown>>>();
const coll = (c: string) => {
  let m = data.get(c);
  if (!m) data.set(c, (m = new Map()));
  return m;
};
const ops: string[] = [];
const uri = (c: string, rkey: string) => `at://${DID}/${c}/${rkey}`;
let seq = 0;
const agent = {
  did: DID,
  com: {
    atproto: {
      repo: {
        listRecords: async (p: { collection: string }) => ({
          data: {
            records: [...coll(p.collection).entries()]
              .sort(([a], [b]) => (a < b ? 1 : -1))
              .map(([rkey, value]) => ({ uri: uri(p.collection, rkey), cid: "c", value })),
          },
        }),
        getRecord: async (p: { collection: string; rkey: string }) => {
          const value = coll(p.collection).get(p.rkey);
          if (!value) throw Object.assign(new Error("RecordNotFound"), { status: 400, error: "RecordNotFound" });
          return { data: { uri: uri(p.collection, p.rkey), cid: "c", value } };
        },
        createRecord: async (p: { collection: string; rkey?: string; record: Record<string, unknown> }) => {
          const rkey = p.rkey ?? `3n${++seq}`;
          ops.push(`create ${p.collection}/${rkey}`);
          coll(p.collection).set(rkey, p.record);
          return { data: { uri: uri(p.collection, rkey), cid: `c${++seq}` } };
        },
        putRecord: async (p: { collection: string; rkey: string; record: Record<string, unknown> }) => {
          ops.push(`put ${p.collection}/${p.rkey}`);
          coll(p.collection).set(p.rkey, p.record);
          return { data: { uri: uri(p.collection, p.rkey), cid: `c${++seq}` } };
        },
        deleteRecord: async (p: { collection: string; rkey: string }) => {
          ops.push(`delete ${p.collection}/${p.rkey}`);
          coll(p.collection).delete(p.rkey);
          return { data: {} };
        },
      },
    },
  },
};

// TMDB: every show has two seasons of 8 aired episodes.
globalThis.fetch = (async (input: string | URL) => {
  const p = new URL(String(input)).pathname.replace(/^\/3/, "");
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  let m = /^\/tv\/(\d+)$/.exec(p);
  if (m) {
    return json({
      id: Number(m[1]),
      name: `Show ${m[1]}`,
      first_air_date: "2020-01-01",
      poster_path: "/p.jpg",
      backdrop_path: "/b.jpg",
      seasons: [1, 2].map((n) => ({ season_number: n, episode_count: 8, name: `Season ${n}`, air_date: "2020-01-01" })),
    });
  }
  m = /^\/tv\/(\d+)\/season\/(\d+)$/.exec(p);
  if (m) {
    return json({
      episodes: Array.from({ length: 8 }, (_, i) => ({ id: 1000 + i, episode_number: i + 1, name: `E${i + 1}`, air_date: "2020-01-01" })),
    });
  }
  m = /^\/tv\/(\d+)\/season\/(\d+)\/episode\/(\d+)$/.exec(p);
  if (m) return json({ id: 5000 + Number(m[3]) });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const { setWriteListener } = await import("../src/lib/atproto/writeObserver.ts");
const { openStore } = await import("../src/lib/appview/store.ts");
const derive = await import("../src/lib/appview/derive.ts");
const store = openStore(":memory:");
// The service's write-through, reduced to what it does for these collections.
setWriteListener((e) => {
  if (e.op === "unknownBatch" || !derive.isIndexedCollection(e.collection)) return;
  if (e.op === "delete") store.applyDelete(e.did, e.collection, e.rkey);
  else store.applyUpsert(e.did, e.collection, e.rkey, e.cid, e.dest.kind === "space" ? "space" : "repo", e.record);
});

const records = await import("../src/lib/atproto/records.ts");
const { watchingInputsFromIndex } = await import("../src/lib/appview/readers.ts");
const { watchingFrom } = await import("../src/lib/watching.ts");
const { NEXT_UP_FLOOR, shownInNextUp } = await import("../src/lib/watchingRank.ts");

const Lcw = "currently_watching_tv_shows";
const Ltw = "tv_show_watchlist";
const Lws = "watched_tv_shows";
for (const listType of [Lcw, Ltw, Lws]) {
  coll(LIST).set(listType, { $type: LIST, listType, name: listType, createdAt: "2026-01-01T00:00:00.000Z" });
}
const eps = (...pairs: [number, number][]) => pairs.map(([s, e]) => ({ seasonNumber: s, episodeNumber: e }));
const item = (id: number, listType: string, extra: Record<string, unknown> = {}) => ({
  $type: ITEM,
  creativeWorkType: "tv_show",
  identifiers: { tmdbId: String(id) },
  listType,
  listUri: listUri(listType),
  title: `Show ${id}`,
  addedAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});
const seed = (id: number, value: Record<string, unknown>) => {
  coll(ITEM).set(String(id), value);
  store.applyUpsert(DID, ITEM, String(id), `seed-${id}`, "repo", value);
};
const NOW = Date.parse("2026-12-19T12:00:00Z");
const DAY = 86_400_000;

console.log("lexicon");
{
  const lex = JSON.parse(fs.readFileSync(new URL("../lexicons/at.stim.tv.listItem.json", import.meta.url), "utf8"));
  const rec = lex.defs.main.record;
  check("listItem declares nextUpHiddenAt, a datetime", rec.properties.nextUpHiddenAt?.type === "string" && rec.properties.nextUpHiddenAt?.format === "datetime");
  check("…optional (not in required)", !rec.required.includes("nextUpHiddenAt"));
}

console.log("record write: setNextUpHidden");
{
  seed(1, item(1, Lcw, {
    watchedEpisodes: eps([1, 1], [1, 2]),
    posterUrl: "https://image.tmdb.org/t/p/w500/x.jpg",
    someOtherClientField: "kept",
  }));
  const before = structuredClone(coll(ITEM).get("1")!);
  ops.length = 0;
  const r = await records.setNextUpHidden(agent as never, DID, 1, true, "2026-12-19T10:00:00.000Z");
  const after = coll(ITEM).get("1")!;
  check("one putRecord at the show's own key", r.found && r.changed && ops.join() === `put ${ITEM}/1`, ops);
  check("nextUpHiddenAt set", after.nextUpHiddenAt === "2026-12-19T10:00:00.000Z");
  const { nextUpHiddenAt: _h, ...rest } = after;
  check("every other field as it was (episodes, shelf, other clients' fields)", JSON.stringify(rest) === JSON.stringify(before), rest);
  check("reads as hidden", records.isNextUpHidden(after) && records.toCurrentlyWatching([{ value: after }])[0].nextUpHidden === true);

  ops.length = 0;
  const again = await records.setNextUpHidden(agent as never, DID, 1, true);
  check("hiding again writes nothing", again.found && !again.changed && ops.length === 0, ops);

  const none = await records.setNextUpHidden(agent as never, DID, 999, true);
  check("a show with no shelf item: nothing written", !none.found && ops.length === 0);

  // The index has it, from the write-through alone.
  const idx = watchingInputsFromIndex(store, DID, NOW);
  check("index: the item is hidden at once (no rescan)", idx.items.find((i) => i.tmdbId === 1)?.nextUpHidden === true, idx.items);

  ops.length = 0;
  const undo = await records.setNextUpHidden(agent as never, DID, 1, false);
  check("undo: one putRecord, the field gone, the rest as before", undo.changed && ops.join() === `put ${ITEM}/1` && JSON.stringify(coll(ITEM).get("1")) === JSON.stringify(before));
  check("index: shown again", !watchingInputsFromIndex(store, DID, NOW).items.find((i) => i.tmdbId === 1)?.nextUpHidden);
  ops.length = 0;
  await records.setNextUpHidden(agent as never, DID, 1, false);
  check("undo again writes nothing", ops.length === 0);
  check("a value that isn't a datetime doesn't hide", !records.isNextUpHidden({ nextUpHiddenAt: "soon" }) && !records.isNextUpHidden({ nextUpHiddenAt: 5 }));
}

console.log("what clears it");
{
  await records.setNextUpHidden(agent as never, DID, 1, true);
  await records.upsertListItemWithHistory(agent as never, DID, { tmdbId: 1, title: "Show 1", season: 1, episode: 3 });
  const v = coll(ITEM).get("1")!;
  check("logging an episode brings the show back", v.nextUpHiddenAt === undefined && (v.watchedEpisodes as unknown[]).length === 3, v);
  check("index agrees", !watchingInputsFromIndex(store, DID, NOW).items.find((i) => i.tmdbId === 1)?.nextUpHidden);

  await records.setNextUpHidden(agent as never, DID, 1, true);
  await records.upsertListItemWithHistory(agent as never, DID, { tmdbId: 1, title: "Show 1", season: 1, episode: 1 });
  check("…a rewatch log too", coll(ITEM).get("1")!.nextUpHiddenAt === undefined);

  await records.setNextUpHidden(agent as never, DID, 1, true);
  const wl = await records.addToWatchlist(agent as never, DID, { tmdbId: 1, title: "Show 1" });
  const w = coll(ITEM).get("1")!;
  check("putting it on the watchlist brings it back (episodes kept)", wl.state === "watchlist" && w.listType === Ltw && w.nextUpHiddenAt === undefined && (w.watchedEpisodes as unknown[]).length === 3, w);

  await records.setNextUpHidden(agent as never, DID, 1, true);
  const off = await records.removeFromWatchlist(agent as never, DID, 1);
  const o = coll(ITEM).get("1")!;
  check("taking it off the watchlist (back to Currently Watching) keeps it removed", off.state === "watching" && o.listType === Lcw && typeof o.nextUpHiddenAt === "string", o);
  check("removing never touched the episodes", (o.watchedEpisodes as unknown[]).length === 3);
}

console.log("Next up (watchingFrom, TMDB stubbed)");
{
  type CW = Awaited<ReturnType<typeof records.listCurrentlyWatching>>[number];
  const cw = (tmdbId: number, hidden = false): CW => ({
    tmdbId,
    title: `Show ${tmdbId}`,
    posterUrl: null,
    year: null,
    addedAt: "",
    watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }],
    ...(hidden ? { nextUpHidden: true } : {}),
  });
  const ids = (r: { shows: { tmdbId: number }[] }) => r.shows.map((s) => s.tmdbId).join(",");
  // 10 and 11 watched this week; 20..24 started long ago (the floor's pool).
  const last = new Map<number, number>([[10, NOW - DAY], [11, NOW - 2 * DAY]]);
  const older = new Map<number, number>([...last, [20, NOW - 300 * DAY], [21, NOW - 400 * DAY], [22, NOW - 500 * DAY], [23, NOW - 600 * DAY], [24, NOW - 700 * DAY]]);
  const all = [10, 11, 20, 21, 22, 23, 24];
  const run = (hidden: number[], adds: (CW & { addedMs: number })[] = []) =>
    watchingFrom(all.map((id) => cw(id, hidden.includes(id))), last, NOW, adds, () => older);

  const base = await run([]);
  check(`floor is ${NEXT_UP_FLOOR}: two recent shows, two from the pool`, NEXT_UP_FLOOR === 4 && ids(base) === "10,11,20,21", ids(base));
  const r1 = await run([10]);
  check("a removed recent show is gone; the floor pads from the rest", ids(r1) === "11,20,21,22", ids(r1));
  const r2 = await run([10, 20]);
  check("a removed pool show is never padding", ids(r2) === "11,21,22,23", ids(r2));
  check("…and isn't counted as in progress or recent", r2.inProgressCount === 5 && r2.recentCount === 1, r2);
  const add = { ...cw(30, true), watchedEpisodes: [], addedMs: NOW - DAY };
  const r3 = await run([], [add]);
  check("a removed watchlist add is never bumped in", !r3.shows.some((s) => s.tmdbId === 30), ids(r3));
  const r4 = await run([], [{ ...add, nextUpHidden: undefined }]);
  check("…while one not removed is", r4.shows.some((s) => s.tmdbId === 30), ids(r4));
  const everything = await run(all);
  check("everything removed: no cards, 'nothing in progress'", everything.shows.length === 0 && everything.inProgressCount === 0);
  check("shownInNextUp drops only hidden items", shownInNextUp([{ nextUpHidden: true }, {}, { nextUpHidden: false }]).length === 2);
}

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall checks passed");
