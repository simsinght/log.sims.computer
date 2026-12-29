/**
 * Offline checks for "Bump next" (Discover's season card and the Watchlist
 * page; the shelf item's optional `nextUpBumpedAt`, at.stim.tv.listItem,
 * modelled on `nextUpHiddenAt`):
 *  - the record write: setNextUpBumped puts the same record back at the
 *    same key with only `nextUpBumpedAt` added (and `nextUpHiddenAt`
 *    dropped), every other field kept; no write when nothing changes; only
 *    a watchlist show can be bumped; the lexicon declares the field,
 *    optional;
 *  - the index: the write-through stores it and the Next up inputs
 *    (watchingInputsFromIndex) see it at once, past the 30-day add window;
 *  - what clears it: logging an episode, taking the show off the
 *    watchlist (deleted, or back to Currently Watching with episodes);
 *  - Next up (nextUpCandidates, watchingFrom with TMDB stubbed): bumped
 *    shows first, most recently bumped first, ahead of this week's shows,
 *    whatever their last watch (past 180 days) or add date (past 30 days);
 *    an unstarted one starts at S1E1; one whose next episode hasn't aired
 *    makes no card (no "upcoming" card) and doesn't block the rest;
 *  - Discover's watchlist add with `fromWatched` moves a Watched Shows item
 *    onto the watchlist with its episodes (and not without it).
 * No network, no accounts: an in-memory PDS behind a fake agent. Run: node
 * scripts/nextup-bump-check.ts (Node >= 22.18). Exits non-zero on any failure.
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

const DID = "did:plc:nextupbumpcheck";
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

// TMDB: every show has two seasons of 8 aired episodes, except show 50,
// whose first season airs next year, and show 60 (the owner's case: S1
// aired, S2 premiering 2027-01-24).
globalThis.fetch = (async (input: string | URL) => {
  const p = new URL(String(input)).pathname.replace(/^\/3/, "");
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  let m = /^\/tv\/(\d+)$/.exec(p);
  if (m) {
    const future = m[1] === "50";
    if (m[1] === "60") {
      return json({
        id: 60,
        name: "Show 60",
        first_air_date: "2025-02-01",
        poster_path: "/p.jpg",
        backdrop_path: "/b.jpg",
        seasons: [
          { season_number: 1, episode_count: 8, name: "Season 1", air_date: "2025-02-01" },
          { season_number: 2, episode_count: 8, name: "Season 2", air_date: "2027-01-24" },
        ],
        last_episode_to_air: { season_number: 1, episode_number: 8, air_date: "2025-03-20" },
        next_episode_to_air: { season_number: 2, episode_number: 1, air_date: "2027-01-24" },
      });
    }
    return json({
      id: Number(m[1]),
      name: `Show ${m[1]}`,
      first_air_date: future ? "2027-03-01" : "2020-01-01",
      poster_path: "/p.jpg",
      backdrop_path: "/b.jpg",
      seasons: [1, 2].map((n) => ({ season_number: n, episode_count: 8, name: `Season ${n}`, air_date: future ? "2027-03-01" : "2020-01-01" })),
    });
  }
  m = /^\/tv\/(\d+)\/season\/(\d+)$/.exec(p);
  if (m) {
    const future = m[1] === "50" || (m[1] === "60" && m[2] === "2");
    const when = m[1] === "60" ? "2027-01-24" : "2027-03-01";
    const sn = m[2];
    return json({
      episodes: Array.from({ length: 8 }, (_, i) => ({ id: 1000 + i, episode_number: i + 1, name: `E${i + 1}`, air_date: future ? when : "2020-01-01", still_path: `/s${sn}e${i + 1}.jpg` })),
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
setWriteListener((e) => {
  if (e.op === "unknownBatch" || !derive.isIndexedCollection(e.collection)) return;
  if (e.op === "delete") store.applyDelete(e.did, e.collection, e.rkey);
  else store.applyUpsert(e.did, e.collection, e.rkey, e.cid, e.dest.kind === "space" ? "space" : "repo", e.record);
});

const records = await import("../src/lib/atproto/records.ts");
const { watchingInputsFromIndex } = await import("../src/lib/appview/readers.ts");
const { watchingFrom } = await import("../src/lib/watching.ts");
const { bumpedShows, nextUpCandidates } = await import("../src/lib/watchingRank.ts");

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
const NOW = Date.parse("2026-12-25T12:00:00Z");
const DAY = 86_400_000;

console.log("lexicon");
{
  const lex = JSON.parse(fs.readFileSync(new URL("../lexicons/at.stim.tv.listItem.json", import.meta.url), "utf8"));
  const rec = lex.defs.main.record;
  check("listItem declares nextUpBumpedAt, a datetime", rec.properties.nextUpBumpedAt?.type === "string" && rec.properties.nextUpBumpedAt?.format === "datetime");
  check("…optional (not in required)", !rec.required.includes("nextUpBumpedAt"));
}

console.log("record write: setNextUpBumped");
{
  // On the watchlist since January (far past the 30-day add window), hidden from Next up once.
  seed(1, item(1, Ltw, { nextUpHiddenAt: "2026-06-01T00:00:00.000Z", someOtherClientField: "kept", posterUrl: "https://image.tmdb.org/t/p/w500/x.jpg" }));
  const before = structuredClone(coll(ITEM).get("1")!);
  ops.length = 0;
  const r = await records.setNextUpBumped(agent as never, DID, 1, true, "2026-12-25T10:00:00.000Z");
  const after = coll(ITEM).get("1")!;
  check("one putRecord at the show's own key", r.found && r.changed && ops.join() === `put ${ITEM}/1`, ops);
  check("nextUpBumpedAt set", after.nextUpBumpedAt === "2026-12-25T10:00:00.000Z");
  check("bumping drops nextUpHiddenAt", after.nextUpHiddenAt === undefined);
  const { nextUpBumpedAt: _b, ...rest } = after;
  const { nextUpHiddenAt: _h, ...restBefore } = before;
  check("every other field as it was", JSON.stringify(rest) === JSON.stringify(restBefore), rest);
  check("reads as bumped (ms)", records.nextUpBumpedMs(after) === Date.parse("2026-12-25T10:00:00.000Z"));

  ops.length = 0;
  const again = await records.setNextUpBumped(agent as never, DID, 1, true);
  check("bumping again writes nothing", again.found && !again.changed && ops.length === 0, ops);

  seed(2, item(2, Lcw, { watchedEpisodes: eps([1, 1]) }));
  const notWl = await records.setNextUpBumped(agent as never, DID, 2, true);
  check("a show not on the watchlist can't be bumped: nothing written", !notWl.found && ops.length === 0 && coll(ITEM).get("2")!.nextUpBumpedAt === undefined);
  const none = await records.setNextUpBumped(agent as never, DID, 999, true);
  check("a show with no shelf item: nothing written", !none.found && ops.length === 0);

  const idx = watchingInputsFromIndex(store, DID, NOW);
  const add = idx.recentAdds.find((a) => a.tmdbId === 1);
  check("index: bumped at once, though added 11 months ago (the 30-day window doesn't apply)", add?.nextUpBumpedMs === Date.parse("2026-12-25T10:00:00.000Z"), idx.recentAdds);
  check("index: the watchlist ids for Discover's card", idx.watchlistTmdbIds.includes(1) && !idx.watchlistTmdbIds.includes(2));

  ops.length = 0;
  const undo = await records.setNextUpBumped(agent as never, DID, 1, false);
  check("undo: one putRecord, the field gone", undo.changed && ops.join() === `put ${ITEM}/1` && coll(ITEM).get("1")!.nextUpBumpedAt === undefined);
  check("index: no longer a recent add (old, unbumped)", !watchingInputsFromIndex(store, DID, NOW).recentAdds.some((a) => a.tmdbId === 1));
  ops.length = 0;
  await records.setNextUpBumped(agent as never, DID, 1, false);
  check("undo again writes nothing", ops.length === 0);
  check("a value that isn't a datetime isn't a bump", records.nextUpBumpedMs({ listType: Ltw, nextUpBumpedAt: "soon" }) === undefined);
  check("a bump off the watchlist means nothing", records.nextUpBumpedMs({ listType: Lcw, nextUpBumpedAt: "2026-12-25T10:00:00.000Z" }) === undefined);
}

console.log("what clears it");
{
  await records.setNextUpBumped(agent as never, DID, 1, true);
  await records.upsertListItemWithHistory(agent as never, DID, { tmdbId: 1, title: "Show 1", season: 1, episode: 1 });
  const v = coll(ITEM).get("1")!;
  check("logging an episode drops the bump (the show is Watching now)", v.nextUpBumpedAt === undefined && v.listType === Lcw, v);

  await records.addToWatchlist(agent as never, DID, { tmdbId: 1, title: "Show 1" });
  await records.setNextUpBumped(agent as never, DID, 1, true);
  const off = await records.removeFromWatchlist(agent as never, DID, 1);
  const o = coll(ITEM).get("1")!;
  check("off the watchlist with episodes (back to Watching): bump dropped, episodes kept", off.state === "watching" && o.nextUpBumpedAt === undefined && (o.watchedEpisodes as unknown[]).length === 1, o);

  seed(3, item(3, Ltw));
  await records.setNextUpBumped(agent as never, DID, 3, true);
  await records.removeFromWatchlist(agent as never, DID, 3);
  check("off the watchlist with nothing watched: the item (and the bump) gone", !coll(ITEM).has("3"));
  check("index agrees", !watchingInputsFromIndex(store, DID, NOW).recentAdds.some((a) => a.tmdbId === 3));
}

console.log("Discover's add for a finished show: fromWatched");
{
  seed(4, item(4, Lws, { watchedEpisodes: eps([1, 1], [1, 2]) }));
  const plain = await records.addToWatchlist(agent as never, DID, { tmdbId: 4, title: "Show 4" });
  check("without it: a Watched Shows item stays put ('watched')", plain.state === "watched" && coll(ITEM).get("4")!.listType === Lws);
  const moved = await records.addToWatchlist(agent as never, DID, { tmdbId: 4, title: "Show 4", fromWatched: true });
  const m = coll(ITEM).get("4")!;
  check("with it: moved onto the watchlist with its episodes", moved.state === "watchlist" && m.listType === Ltw && (m.watchedEpisodes as unknown[]).length === 2, m);
}

console.log("Next up order (nextUpCandidates)");
{
  type I = { tmdbId: number; nextUpBumpedMs?: number };
  const last = new Map<number, number>([[10, NOW - DAY], [11, NOW - 3 * DAY], [12, NOW - 40 * DAY], [13, NOW - 50 * DAY]]);
  const recent: I[] = [{ tmdbId: 10 }, { tmdbId: 11 }, { tmdbId: 12 }, { tmdbId: 13 }];
  const adds = [{ tmdbId: 20, addedMs: NOW - 2 * DAY }];
  const bumped = bumpedShows<I>(
    [{ tmdbId: 30, nextUpBumpedMs: NOW - 5 * DAY }, { tmdbId: 11, nextUpBumpedMs: NOW - DAY }],
    [{ tmdbId: 31, nextUpBumpedMs: NOW - 2 * DAY }, { tmdbId: 30, nextUpBumpedMs: NOW - 5 * DAY }],
  );
  check("bumpedShows: most recently bumped first, each once", bumped.map((b) => b.tmdbId).join() === "11,31,30", bumped);
  const tag = { watching: "", bumped: "b", add: "w" } as const;
  const order = nextUpCandidates<I>(recent, last, adds, NOW, bumped);
  const o = order.map((c) => `${c.item.tmdbId}${tag[c.group]}`).join(",");
  check("the 3 most recently watched first, then bumped (newest bump first), the adds, the rest; each once", o === "10,12,13,11b,31b,30b,20w", o);
  check("no bumps: watched 3, the add, the rest", nextUpCandidates<I>(recent, last, adds, NOW).map((c) => `${c.item.tmdbId}${tag[c.group]}`).join() === "10,11,12,20w,13");
}

console.log("Next up cards (watchingFrom, TMDB stubbed)");
{
  type CW = Awaited<ReturnType<typeof records.listCurrentlyWatching>>[number];
  const cw = (tmdbId: number, extra: Partial<CW> = {}): CW => ({
    tmdbId,
    title: `Show ${tmdbId}`,
    posterUrl: null,
    year: null,
    addedAt: "",
    watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }],
    ...extra,
  });
  const ids = (r: { shows: { tmdbId: number; upcoming?: unknown }[] }) => r.shows.map((s) => `${s.tmdbId}${s.upcoming ? "*" : ""}`).join(",");
  const last = new Map<number, number>([[10, NOW - DAY], [11, NOW - 2 * DAY], [12, NOW - 3 * DAY], [13, NOW - 4 * DAY]]);
  const items = [10, 11, 12, 13].map((id) => cw(id));
  // 40: on the watchlist since a year ago, never watched, bumped. 41:
  // watched long ago (past 180 days), on the watchlist, bumped earlier.
  const old = Date.parse("2025-12-01T00:00:00Z");
  const b40 = { ...cw(40, { watchedEpisodes: [], nextUpBumpedMs: NOW - DAY }), addedMs: old };
  const b41 = cw(41, { nextUpBumpedMs: NOW - 2 * DAY });
  const r = await watchingFrom([...items, b41], last, NOW, [b40, { ...b41, addedMs: old }], () => last);
  check("bumped shows right after the 2 most recently watched, newest bump first, then the rest", ids(r).startsWith("10,11,40,41,12,13"), ids(r));
  const c40 = r.shows.find((s) => s.tmdbId === 40);
  check("an unstarted bumped show starts at S1E1", c40?.next.seasonNumber === 1 && c40.next.episodeNumber === 1, c40?.next);
  const c41 = r.shows.find((s) => s.tmdbId === 41);
  check("a bumped show last watched over 180 days ago still comes, at its next episode", c41?.next.seasonNumber === 1 && c41.next.episodeNumber === 2, c41?.next);
  // The still of the episode after the card's (prefetched when its log is
  // confirmed): S1E3's, from the season listing already read.
  check("a card carries the still of the episode after its own (S1E3)", /\/w780\/s1e3\.jpg$/.test(c41?.afterStillUrl ?? ""), c41?.afterStillUrl);
  check("…and none for an upcoming card", r.shows.every((x) => !x.upcoming || !x.afterStillUrl));
  check("the bumped ids are reported (for Discover's card)", JSON.stringify(r.bumpedTmdbIds?.sort()) === "[40,41]", r.bumpedTmdbIds);
  const b50 = { ...cw(50, { watchedEpisodes: [], nextUpBumpedMs: NOW }), addedMs: NOW - DAY };
  const r2 = await watchingFrom(items, last, NOW, [b50], () => last);
  check("a bumped show with nothing aired: an upcoming card (S1E1), 3rd (never higher)", ids(r2) === "10,11,50*,12,13", ids(r2));
  check("…saying when", r2.shows.find((s) => s.tmdbId === 50)?.upcoming?.label === "Upcoming · Mar 1, 2027", r2.shows.find((s) => s.tmdbId === 50)?.upcoming);
  const hiddenAndBumped = { ...b40, nextUpHidden: true };
  const r3 = await watchingFrom(items, last, NOW, [hiddenAndBumped], () => last);
  check("hidden wins if a record somehow says both (never written by tvlog)", !r3.shows.some((s) => s.tmdbId === 40), ids(r3));

  // The owner's case: four shows in progress; a finished-S1 show (watched
  // two months ago) just put on the watchlist, S2 premieres Jan 24.
  const s1 = Array.from({ length: 8 }, (_, i) => ({ seasonNumber: 1, episodeNumber: i + 1 }));
  const cse = cw(60, { watchedEpisodes: s1 });
  const lastWithCse = new Map([...last, [60, NOW - 60 * DAY]]);
  const r4 = await watchingFrom([...items, cse], lastWithCse, NOW, [{ ...cse, addedMs: NOW - 3_600_000 }], () => lastWithCse);
  check("owner's case: the new add (newest action) is an upcoming S2E1 card 3rd, 5 cards", ids(r4) === "10,11,60*,12,13", ids(r4));
  const c60 = r4.shows.find((s) => s.tmdbId === 60);
  check("…'Upcoming · Jan 24', S2E1", c60?.upcoming?.label === "Upcoming · Jan 24" && c60.next.seasonNumber === 2 && c60.next.episodeNumber === 1, c60);
  const r5 = await watchingFrom([...items, cse], lastWithCse, NOW, [], () => lastWithCse);
  check("…while the same show on Currently Watching, caught up, has no card (back on air day, as before)", !r5.shows.some((s) => s.tmdbId === 60), ids(r5));
  const one = await watchingFrom([cw(10), cse], lastWithCse, NOW, [{ ...cse, addedMs: NOW - 3_600_000 }, { ...cw(70, { watchedEpisodes: [] }), addedMs: NOW - 2 * DAY }], () => lastWithCse);
  check("never above 3rd: one show in progress, the upcoming add waits behind a watchable add", ids(one) === "10,70,60*", ids(one));
}

console.log("the next still is loaded when Log is confirmed (source)");
{
  const src = fs.readFileSync(new URL("../src/components/Watching.tsx", import.meta.url), "utf8");
  check("Next up prefetches in the sheet's onSubmitting, at the card's own image sizes", /onSubmitting=\{\(\) => \{[\s\S]*?prefetchArt\(card\?\.afterStillUrl, WATCHING_IMAGE_SIZES\)/.test(src));
  check("…and nowhere else (not on the check's tap, not on load)", (src.match(/prefetchArt\(/g) ?? []).length === 1);
  const dlg = fs.readFileSync(new URL("../src/components/LogDialog.tsx", import.meta.url), "utf8");
  check("the sheet calls onSubmitting once its Log is tapped, before the write", /setSubmitting\(true\);\s*setError\(null\);\s*onSubmitting\?\.\(\);\s*try \{\s*const picked = currentWhen\(\);\s*await apiJson\(\s*"\/api\/log"/.test(dlg));
  const pre = fs.readFileSync(new URL("../src/lib/client/prefetchArt.ts", import.meta.url), "utf8");
  check("the prefetch asks next/image for the srcset it will render (getImageProps, fill, sizes)", /getImageProps\(\{ src, alt: "", fill: true, sizes \}\)/.test(pre) && /img\.srcset = props\.srcSet/.test(pre));
}

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall checks passed");
