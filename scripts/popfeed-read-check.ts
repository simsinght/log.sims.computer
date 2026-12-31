/**
 * Offline checks for reading Popfeed where it lives (src/lib/sources), with
 * fixture records in the shapes seen on Popfeed accounts (December 2026):
 *
 *  - shelves: a shelf item with no listType of its own (the list says), the
 *    legacy tmdbTvSeriesId key, movies left out, Popfeed's other lists not
 *    shown;
 *  - the rule, per show one source decides: a show only in Popfeed shows
 *    (cid "": never written); a show tvlog has an item for (an account the
 *    old copy ran for, or one acted on in tvlog) is tvlog's alone, Popfeed's
 *    ticks for it not added; each show once;
 *  - actions on a Popfeed-only show stick by writing tvlog's own item from
 *    what was shown: unticking an episode, taking a show off the watchlist
 *    (tvlog's empty Currently Watching item, read as no shelf), Next up's
 *    Remove; no social.popfeed.* record is ever written;
 *  - ratings: a season names its show by tmdbTvSeriesId, never its own
 *    tmdbId; a rating of 0 is none; a spoiler text is shown like any; the latest
 *    review of a subject; episode reviews and movies left out; "tv" is a
 *    show;
 *  - never delaying a page: readers use the stored snapshot only (no
 *    Popfeed read); a request with none or a stale one starts a background
 *    refresh and returns at once (one per account, at most MAX_REFRESHES,
 *    failures swallowed); the index path merges the snapshot with no
 *    network; the snapshot survives a restart (the durable backend), is
 *    fresh for an hour (a day with no Popfeed records), and is dropped with
 *    TVLOG_POPFEED=off.
 *
 * No network, no accounts. Run: node scripts/popfeed-read-check.ts (Node >= 22.18).
 */
import "./app-loader.ts";
import type { Agent } from "@atproto/api";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const P = await import("../src/lib/sources/popfeed.ts");
const R = await import("../src/lib/sources/read.ts");
const L = await import("../src/lib/lists.ts");
const C = await import("../src/lib/atproto/listCopy.ts");
const records = await import("../src/lib/atproto/records.ts");
const { unwatchEpisode } = await import("../src/lib/atproto/unwatchEpisode.ts");
const { resetBudgets } = await import("../src/lib/atproto/writeBudget.ts");

globalThis.fetch = (async () => {
  throw new Error("offline");
}) as typeof fetch;

const DID = "did:plc:popfeedread";
const PF_LIST = L.POPFEED_LIST_COLLECTION;
const PF_ITEM = L.POPFEED_LIST_ITEM_COLLECTION;
const pfUri = (rkey: string) => `at://${DID}/${PF_LIST}/${rkey}`;
const own = (c: string, rkey: string) => `at://${DID}/${c}/${rkey}`;
const NOW = "2026-12-28T12:00:00.000Z";

const pfLists: Record<string, Record<string, unknown>> = {
  "3pcw": { $type: PF_LIST, name: "Currently Watching", listType: "currently_watching_tv_shows", createdAt: "2026-01-01T00:00:00.000Z" },
  "3pws": { $type: PF_LIST, name: "Watched Shows", listType: "watched_tv_shows", createdAt: "2026-01-01T00:00:00.000Z" },
  "3pwl": { $type: PF_LIST, name: "TV Watchlist", listType: "tv_show_watchlist", createdAt: "2026-01-01T00:00:00.000Z" },
  "3pwm": { $type: PF_LIST, name: "Watched Movies", listType: "watched_movies", createdAt: "2026-01-01T00:00:00.000Z" },
  // A TV-only list made in Popfeed: not shown (tvlog shows the shelves only).
  "3pdef": { $type: PF_LIST, name: "Faves", listType: "default", createdAt: "2026-12-10T00:00:00.000Z" },
};
const item = (id: string, listRkey: string, extra: Record<string, unknown> = {}) => ({
  $type: PF_ITEM,
  creativeWorkType: "tv_show",
  identifiers: { tmdbId: id },
  listUri: pfUri(listRkey),
  title: `Show ${id}`,
  addedAt: "2026-02-01T00:00:00.000Z",
  ...extra,
});
const pfItems: Record<string, Record<string, unknown>> = {
  // No listType of its own: the list says Currently Watching.
  "3i01": item("2316", "3pcw", { watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }, { seasonNumber: 1, episodeNumber: 2 }] }),
  // Also in tvlog (the old copy ran), with a tick added in Popfeed since.
  "3i02": item("1396", "3pws", { listType: "watched_tv_shows", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }, { seasonNumber: 5, episodeNumber: 16 }] }),
  // The legacy id key, on the watchlist.
  "3i03": { ...item("x", "3pwl", { listType: "tv_show_watchlist" }), identifiers: { tmdbTvSeriesId: "1100" } },
  // A watched show in Popfeed only.
  "3i06": item("1668", "3pws", { listType: "watched_tv_shows", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }] }),
  // Movies: one on a movie shelf, one mis-shelved on a TV shelf.
  "3i04": { ...item("603", "3pwm"), creativeWorkType: "movie" },
  "3i05": { ...item("13", "3pwl", { listType: "tv_show_watchlist" }), creativeWorkType: "movie" },
  "3i07": item("4607", "3pdef"),
};
const keyed = (c: Record<string, Record<string, unknown>>) =>
  Object.entries(c)
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([rkey, value]) => ({ rkey, value }));

const ownLists = ["currently_watching_tv_shows", "watched_tv_shows", "tv_show_watchlist"].map((t) => ({
  uri: own(L.LIST_COLLECTION, t),
  cid: "c",
  value: { $type: L.LIST_COLLECTION, name: t, listType: t, createdAt: "2026-12-08T00:00:00.000Z" },
}));
const shelfItem = (id: string, listType: string, eps: [number, number][]) => ({
  uri: own(L.LIST_ITEM_COLLECTION, id),
  cid: `c${id}`,
  value: {
    $type: L.LIST_ITEM_COLLECTION,
    identifiers: { tmdbId: id },
    creativeWorkType: "tv_show",
    listUri: own(L.LIST_COLLECTION, listType),
    listType,
    title: `Mine ${id}`,
    watchedEpisodes: eps.map(([s, e]) => ({ seasonNumber: s, episodeNumber: e })),
    addedAt: "2026-12-08T00:00:00.000Z",
  },
});
const ownItems = [shelfItem("1396", "currently_watching_tv_shows", [[1, 1], [1, 2]]), shelfItem("95396", "currently_watching_tv_shows", [[1, 1]])];
const eps = (v: Record<string, unknown> | undefined) =>
  ((v?.watchedEpisodes as { seasonNumber: number; episodeNumber: number }[]) ?? []).map((e) => `${e.seasonNumber}x${e.episodeNumber}`).sort().join();

console.log("shelves from Popfeed records");
const pf = P.popfeedShelfRecords(DID, keyed(pfLists), keyed(pfItems), NOW);
const pfBy = new Map(pf.items.map((r) => [r.uri.split("/").pop(), r]));
check("the three shelves, no movie shelf, no other list", pf.lists.map((l) => l.value.listType).sort().join() === "currently_watching_tv_shows,tv_show_watchlist,watched_tv_shows", pf.lists.map((l) => l.value.listType));
check("a shelf item with no listType of its own lands on its list's shelf", pfBy.get("2316")?.value.listType === "currently_watching_tv_shows");
check("the legacy tmdbTvSeriesId reads as the show", pfBy.has("1100"));
check("no movie, not even one on a TV shelf; no item of another list", !pfBy.has("603") && !pfBy.has("13") && ![...pfBy.keys()].some((k) => String(k).includes("4607")));
check("none is tvlog's (cid \"\")", pf.items.every((r) => r.cid === "") && pf.lists.every((r) => r.cid === ""));

console.log("per show, one source decides");
const merged = P.mergeListSources({ lists: ownLists, items: ownItems }, pf);
const mBy = new Map(merged.items.map((r) => [r.uri.split("/").pop(), r]));
check("each show once", [...mBy.keys()].sort().join() === "1100,1396,1668,2316,95396", [...mBy.keys()]);
check("a show tvlog has: tvlog's item alone (shelf, ticks, record), Popfeed's tick not added", mBy.get("1396")?.cid === "c1396" && mBy.get("1396")?.value.listType === "currently_watching_tv_shows" && eps(mBy.get("1396")?.value) === "1x1,1x2");
check("a Popfeed-only show is there, unwritten", mBy.get("2316")?.cid === "" && eps(mBy.get("2316")?.value) === "1x1,1x2");
check("a tvlog-only show stays", mBy.get("95396")?.cid === "c95396");
check("the shelves once each (tvlog's)", merged.lists.length === 3 && merged.lists.every((l) => l.cid === "c"));

console.log("ratings from Popfeed reviews");
const review = (rkey: string, extra: Record<string, unknown>) => ({
  rkey,
  value: { $type: "social.popfeed.feed.review", text: "", containsSpoilers: false, createdAt: "2026-11-01T00:00:00.000Z", ...extra },
});
const ratings = P.popfeedRatings([
  review("3r01", { creativeWorkType: "tv_show", identifiers: { tmdbId: "1396" }, title: "Breaking Bad", rating: 9, text: " a review " }),
  review("3r02", { creativeWorkType: "tv_season", identifiers: { tmdbId: "3573", tmdbTvSeriesId: "1396", seasonNumber: 2 }, title: "Season 2", rating: 8 }),
  review("3r03", { creativeWorkType: "tv_season", identifiers: { tmdbTvSeriesId: "1399", seasonNumber: 0 }, rating: 6 }),
  review("3r04", { creativeWorkType: "tv", identifiers: { tmdbId: "95396" }, rating: 10 }),
  review("3r05", { creativeWorkType: "tv_show", identifiers: { tmdbId: "1100" }, rating: 0 }),
  review("3r06", { creativeWorkType: "tv_show", identifiers: { tmdbId: "66732" }, rating: 7, text: "spoiler", containsSpoilers: true }),
  review("3r07", { creativeWorkType: "tv_show", identifiers: { tmdbId: "1399" }, rating: 4, createdAt: "2026-01-01T00:00:00.000Z" }),
  review("3r08", { creativeWorkType: "tv_show", identifiers: { tmdbId: "1399" }, rating: 7, createdAt: "2026-10-01T00:00:00.000Z" }),
  review("3r09", { creativeWorkType: "tv_episode", identifiers: { tmdbId: "62161", tmdbTvSeriesId: "1396", seasonNumber: 5, episodeNumber: 14 }, rating: 10 }),
  review("3r10", { creativeWorkType: "movie", identifiers: { tmdbId: "603" }, rating: 9 }),
]);
check("show and season subjects only", [...ratings.keys()].sort().join() === "1396,1396-s2,1399,1399-s0,66732,95396", [...ratings.keys()]);
check("a season by its show's id, never its own", ratings.get("1396-s2")?.rating === 8 && ratings.get("1396-s2")?.tmdbId === 1396 && ![...ratings.keys()].some((k) => k.startsWith("3573")));
check("the review text, marked as Popfeed's (read-only)", ratings.get("1396")?.review === "a review" && ratings.get("1396")?.source === "popfeed");
check("a season rating carries no season title as the show's", ratings.get("1396-s2")?.title === null);
check("a rating of 0 is none", !ratings.has("1100"));
check("a text flagged as a spoiler is shown, with its stars", ratings.get("66732")?.rating === 7 && ratings.get("66732")?.review === "spoiler");
check("the latest review of a subject", ratings.get("1399")?.rating === 7);
check("'tv' is a show", ratings.get("95396")?.rating === 10);

// --- end to end over an in-memory PDS ------------------------------------
class Pds {
  data = new Map<string, Map<string, Record<string, unknown>>>();
  writes: string[] = [];
  reads: string[] = [];
  coll(c: string) {
    let m = this.data.get(c);
    if (!m) this.data.set(c, (m = new Map()));
    return m;
  }
  get agent(): Agent {
    const self = this;
    const headers = {};
    return {
      did: DID,
      pdsUrl: new URL("https://pds.example"),
      com: {
        atproto: {
          repo: {
            listRecords: async (p: { collection: string }) => {
              self.reads.push(p.collection);
              return { data: { records: [...self.coll(p.collection).entries()].sort(([a], [b]) => (a < b ? 1 : -1)).map(([rkey, value]) => ({ uri: own(p.collection, rkey), cid: `c${rkey}`, value })) } };
            },
            getRecord: async (p: { collection: string; rkey: string }) => {
              const value = self.coll(p.collection).get(p.rkey);
              if (!value) throw Object.assign(new Error("not found"), { status: 400, error: "RecordNotFound" });
              return { data: { uri: own(p.collection, p.rkey), cid: `c${p.rkey}`, value } };
            },
            createRecord: async (p: { collection: string; rkey: string; record: Record<string, unknown> }) => {
              self.coll(p.collection).set(p.rkey, p.record);
              self.writes.push(`create ${p.collection}/${p.rkey}`);
              return { data: { uri: own(p.collection, p.rkey), cid: `c${p.rkey}` }, headers };
            },
            putRecord: async (p: { collection: string; rkey: string; record: Record<string, unknown> }) => {
              self.coll(p.collection).set(p.rkey, p.record);
              self.writes.push(`put ${p.collection}/${p.rkey}`);
              return { data: { uri: own(p.collection, p.rkey), cid: `c${p.rkey}` }, headers };
            },
            deleteRecord: async (p: { collection: string; rkey: string }) => {
              self.coll(p.collection).delete(p.rkey);
              self.writes.push(`delete ${p.collection}/${p.rkey}`);
              return { data: {}, headers };
            },
          },
        },
      },
    } as unknown as Agent;
  }
}
function seeded(): Pds {
  const pds = new Pds();
  for (const [k, v] of Object.entries(pfLists)) pds.coll(PF_LIST).set(k, v);
  for (const [k, v] of Object.entries(pfItems)) pds.coll(PF_ITEM).set(k, v);
  for (const l of ownLists) pds.coll(L.LIST_COLLECTION).set(l.uri.split("/").pop()!, l.value);
  for (const it of ownItems) pds.coll(L.LIST_ITEM_COLLECTION).set(it.uri.split("/").pop()!, it.value);
  pds.coll(P.POPFEED_REVIEW_COLLECTION).set("3r01", review("3r01", { creativeWorkType: "tv_show", identifiers: { tmdbId: "1396" }, rating: 9 }).value);
  return pds;
}

console.log("reading (in-memory PDS): readers never touch Popfeed; a background refresh does");
{
  resetBudgets();
  R.resetSources();
  const pds = seeded();
  const cold = await C.readListRecords(pds.agent, DID);
  check("no snapshot yet: tvlog's records only", cold.items.length === 2, cold.items.map((i) => i.uri));
  check("...and no Popfeed read by the reader", pds.reads.every((c) => !c.startsWith("social.popfeed")), pds.reads);
  // The routing hook: starts the refresh, returns at once.
  const t0 = performance.now();
  R.notePopfeedActivity(pds.agent, DID);
  const ms = performance.now() - t0;
  check("notePopfeedActivity returns at once, a refresh running", ms < 20 && R.popfeedRefreshing(DID), ms);
  R.notePopfeedActivity(pds.agent, DID);
  while (R.popfeedRefreshing(DID)) await new Promise((r) => setTimeout(r, 5));
  const pfReads = pds.reads.filter((c) => c.startsWith("social.popfeed"));
  check("one refresh (a second request joins none): lists, items, reviews read once each", pfReads.sort().join() === "social.popfeed.feed.list,social.popfeed.feed.listItem,social.popfeed.feed.review", pfReads);
  const before = pds.reads.length;
  const r = await C.readListRecords(pds.agent, DID);
  check("then the merged view", r.items.length === 5 && r.lists.length === 3, r.items.map((i) => i.uri));
  const bb = await records.getShowListItem(pds.agent, DID, 1396);
  check("getShowListItem: tvlog's record and ticks only", bb?.cid === "c1396" && bb.watchedEpisodes.length === 2 && bb.state === "watching", bb);
  const office = await records.getShowListItem(pds.agent, DID, 2316);
  check("getShowListItem: a Popfeed-only show, watching, unwritten", office?.cid === "" && office.state === "watching" && office.watchedEpisodes.length === 2, office);
  const watching = (await records.listCurrentlyWatching(pds.agent, DID)).map((w) => w.tmdbId).sort();
  check("home Watching: tvlog's shows and Popfeed's", watching.join() === "1396,2316,95396", watching);
  const wl = (await records.listWatchlist(pds.agent, DID)).map((w) => w.tmdbId);
  check("watchlist: Popfeed's", wl.join() === "1100", wl);
  check("readers read no Popfeed record (the snapshot)", pds.reads.slice(before).every((c) => !c.startsWith("social.popfeed")), pds.reads.slice(before));
  check("fresh: a request starts no refresh", (R.notePopfeedActivity(pds.agent, DID), !R.popfeedRefreshing(DID)));
  await C.ensureOwnLists(pds.agent, DID);
  check("nothing written by reading or by the list gate", pds.writes.length === 0, pds.writes);
}

console.log("actions on Popfeed-only shows stick (tvlog's own item, from what was shown)");
{
  resetBudgets();
  R.resetSources();
  const pds = seeded();
  await R.refreshPopfeedSnapshot(pds.agent, DID);
  const agent = pds.agent;
  check("unwatch an episode ticked in Popfeed only: changed", (await unwatchEpisode(agent, DID, 2316, 1, 2)) === true);
  const office = pds.coll(L.LIST_ITEM_COLLECTION).get("2316");
  check("...tvlog's item written with the rest of what was shown", office?.listType === "currently_watching_tv_shows" && eps(office) === "1x1", office);
  const st = await records.getShowListItem(agent, DID, 2316);
  check("...and the episode stays unwatched", st?.watchedEpisodes.length === 1 && st.cid !== "", st);
  const rm = await records.removeFromWatchlist(agent, DID, 1100);
  check("watchlist remove of a Popfeed-only show: removed, no shelf", rm.removed && rm.state === "none", rm);
  const wl = (await records.listWatchlist(agent, DID)).map((w) => w.tmdbId);
  check("...gone from the watchlist", !wl.includes(1100), wl);
  const st1100 = await records.getShowListItem(agent, DID, 1100);
  check("...and on no shelf (tvlog's empty Currently Watching item)", st1100?.state === "none", st1100);
  const cw = (await records.listCurrentlyWatching(agent, DID)).find((w) => w.tmdbId === 1100);
  check("...no Next up card either (no episodes: what unticking a last episode leaves)", !cw || cw.watchedEpisodes.length === 0, cw);
  const added = await records.addToWatchlist(agent, DID, { tmdbId: 1100, title: "x" });
  check("...and the watchlist button puts it back", added.state === "watchlist" && (await records.listWatchlist(agent, DID)).some((w) => w.tmdbId === 1100), added);
  const hide = await records.setNextUpHidden(agent, DID, 1668, true);
  check("Next up Remove on a Popfeed-only show: found and changed", hide.found && hide.changed, hide);
  const t1668 = pds.coll(L.LIST_ITEM_COLLECTION).get("1668");
  check("...tvlog's item carries it, on Popfeed's shelf with its ticks", typeof t1668?.nextUpHiddenAt === "string" && t1668?.listType === "watched_tv_shows" && eps(t1668) === "1x1", t1668);
  check("no social.popfeed.* record written", pds.writes.every((w) => !w.includes("social.popfeed")), pds.writes);
  check("Popfeed's records untouched", JSON.stringify(pds.coll(PF_ITEM).get("3i01")) === JSON.stringify(pfItems["3i01"]) && pds.coll(PF_ITEM).size === Object.keys(pfItems).length);
}

console.log("the index path: the stored snapshot merged in, no network");
{
  R.resetSources();
  const pds = seeded();
  await R.refreshPopfeedSnapshot(pds.agent, DID);
  const { openStore } = await import("../src/lib/appview/store.ts");
  const { withPopfeed } = await import("../src/lib/appview/withSources.ts");
  const readers = await import("../src/lib/appview/readers.ts");
  const st = openStore(":memory:");
  for (const it of ownItems) st.applyUpsert(DID, L.LIST_ITEM_COLLECTION, it.uri.split("/").pop()!, it.cid, "repo", it.value);
  const reads = pds.reads.length;
  const merged = withPopfeed(st, DID);
  const w = readers.watchingInputsFromIndex(merged, DID).items.map((i) => i.tmdbId).sort();
  check("home inputs: tvlog's and Popfeed's watching shows", w.join() === "1396,2316,95396", w);
  const wl = readers.watchlistFromIndex(merged, DID).map((x) => x.tmdbId);
  check("watchlist: Popfeed's", wl.join() === "1100", wl);
  const bb = readers.showListItemFromIndex(merged, DID, 1396);
  check("show state: tvlog's item for a show it has", bb?.cid === "c1396" && bb.watchedEpisodes.length === 2, bb);
  const of = readers.showListItemFromIndex(merged, DID, 2316);
  check("show state: Popfeed's for a show only it has", of?.cid === "" && of.watchedEpisodes.length === 2, of);
  check("known shows and the watchlist flag include Popfeed's", merged.knownTvIds(DID).includes("2316") && merged.homeFlags(DID).hasWatchlist);
  check("another account's reads are the store's", merged.listItemRecords("did:plc:other", {}).length === 0);
  check("no PDS read at all", pds.reads.length === reads);
  check("no snapshot: the store itself", withPopfeed(st, "did:plc:other") === st);
}

console.log("the snapshot landing: the PDS path's listItem cache, the home's one refresh");
{
  resetBudgets();
  R.resetSources();
  const pds = seeded();
  const ownReads = () => pds.reads.filter((c) => c === L.LIST_ITEM_COLLECTION).length;
  const before = (await records.listCurrentlyWatching(pds.agent, DID)).map((w) => w.tmdbId).sort();
  check("PDS path before the snapshot: tvlog's shows only (and now cached)", before.join() === "1396,95396", before);
  await R.refreshPopfeedSnapshot(pds.agent, DID);
  const n = ownReads();
  const after = (await records.listCurrentlyWatching(pds.agent, DID)).map((w) => w.tmdbId).sort();
  check("...the snapshot landing drops the cached scan: the next read has Popfeed's shows at once", after.join() === "1396,2316,95396" && ownReads() === n + 1, { after, reads: ownReads() - n });
  await R.refreshPopfeedSnapshot(pds.agent, DID);
  const m = ownReads();
  await records.listCurrentlyWatching(pds.agent, DID);
  check("...a refresh that changed nothing keeps it", ownReads() === m, ownReads() - m);

  // The home's pending flag (src/app/page.tsx via readers.popfeedHomePending).
  R.resetSources();
  const slow = seeded();
  const hold: (() => void)[] = [];
  const real = slow.agent;
  const held = { ...real, com: { atproto: { repo: { ...real.com.atproto.repo, listRecords: (p: never) => new Promise((res) => hold.push(() => void real.com.atproto.repo.listRecords(p).then(res))) } } } } as unknown as Agent;
  const yes = () => true;
  const no = () => false;
  check("no refresh running: not pending", !R.popfeedFirstSnapshotPending(DID, yes));
  R.notePopfeedActivity(held, DID);
  check("first refresh running, nothing read yet, no other sign: not pending", !R.popfeedFirstSnapshotPending(DID, no));
  check("...with Popfeed logs or notes in the index: pending", R.popfeedFirstSnapshotPending(DID, yes));
  hold.shift()!();
  await new Promise((r) => setTimeout(r, 5));
  check("...once the refresh has read a Popfeed record: pending without the index", R.popfeedFirstSnapshotPending(DID, no));
  while (R.popfeedRefreshing(DID)) {
    while (hold.length) hold.shift()!();
    await new Promise((r) => setTimeout(r, 5));
  }
  check("the snapshot stored: not pending", !R.popfeedFirstSnapshotPending(DID, yes) && R.popfeedSnapshot(DID) !== null);
  // A later refresh (stale snapshot) is never "first".
  const stale = R.popfeedSnapshot(DID)!;
  stale.checkedAt -= R.SNAPSHOT_TTL_MS + 1;
  R.notePopfeedActivity(held, DID);
  check("a later refresh (a snapshot exists): not pending", R.popfeedRefreshing(DID) && !R.popfeedFirstSnapshotPending(DID, yes));
  while (R.popfeedRefreshing(DID)) {
    while (hold.length) hold.shift()!();
    await new Promise((r) => setTimeout(r, 5));
  }
  // An account with no Popfeed records: its first refresh reads nothing.
  const NONE = "did:plc:nopopfeed";
  const empty = new Pds();
  const emptyHeld = { ...empty.agent, com: { atproto: { repo: { listRecords: (p: never) => new Promise((res) => hold.push(() => void empty.agent.com.atproto.repo.listRecords(p).then(res))) } } } } as unknown as Agent;
  R.notePopfeedActivity(emptyHeld, NONE);
  hold.splice(0).forEach((f) => f());
  await new Promise((r) => setTimeout(r, 5));
  check("an account with no Popfeed records: never pending", !R.popfeedFirstSnapshotPending(NONE, no));
  while (R.popfeedRefreshing(NONE)) {
    while (hold.length) hold.shift()!();
    await new Promise((r) => setTimeout(r, 5));
  }
  // A failed first refresh: the retry doesn't flag the page again.
  const FAIL = "did:plc:pffails";
  const broken = { com: { atproto: { repo: { listRecords: async () => { throw new Error("down"); } } } } } as unknown as Agent;
  R.notePopfeedActivity(broken, FAIL);
  while (R.popfeedRefreshing(FAIL)) await new Promise((r) => setTimeout(r, 5));
  R.notePopfeedActivity(held, FAIL);
  check("after a failed refresh: its retry is not pending", R.popfeedRefreshing(FAIL) && !R.popfeedFirstSnapshotPending(FAIL, yes));
  while (R.popfeedRefreshing(FAIL)) {
    while (hold.length) hold.shift()!();
    await new Promise((r) => setTimeout(r, 5));
  }
  process.env.TVLOG_POPFEED = "off";
  check("TVLOG_POPFEED=off: never pending", !R.popfeedFirstSnapshotPending(DID, yes));
  delete process.env.TVLOG_POPFEED;
  R.resetSources();
}

console.log("paging the snapshot's reads: a short page is the last");
{
  R.resetSources();
  // A PDS that, like the real one, sends a cursor with every page, the last included.
  const paged = (counts: Record<string, number>) => {
    const asked: string[] = [];
    const agent = {
      com: {
        atproto: {
          repo: {
            listRecords: async (p: { collection: string; limit: number; cursor?: string }) => {
              asked.push(p.collection);
              const total = counts[p.collection] ?? 0;
              const from = Number(p.cursor ?? 0);
              const n = Math.max(0, Math.min(p.limit, total - from));
              const records = Array.from({ length: n }, (_, i) => ({
                uri: `at://${DID}/${p.collection}/${p.collection === PF_LIST ? ["3pcw", "3pws", "3pwl"][from + i] : `3x${String(from + i).padStart(5, "0")}`}`,
                cid: "c",
                value: p.collection === PF_LIST ? pfLists[["3pcw", "3pws", "3pwl"][from + i]] : item(String(1000 + from + i), "3pcw"),
              }));
              return { data: { records, cursor: String(from + n) } };
            },
          },
        },
      },
    } as unknown as Agent;
    return { agent, asked };
  };
  const per = (asked: string[]) => [PF_LIST, PF_ITEM, P.POPFEED_REVIEW_COLLECTION].map((c) => asked.filter((x) => x === c).length).join(",");
  {
    const { agent, asked } = paged({ [PF_LIST]: 3, [PF_ITEM]: 7 });
    const snap = await R.refreshPopfeedSnapshot(agent, DID);
    check("a small account: one request per collection (was two)", per(asked) === "1,1,1" && snap.shows.length === 7, { per: per(asked), shows: snap.shows.length });
  }
  {
    const { agent, asked } = paged({ [PF_LIST]: 3, [PF_ITEM]: 280 });
    const snap = await R.refreshPopfeedSnapshot(agent, DID);
    check("280 items: three pages (100, 100, 80), no fourth", per(asked) === "1,3,1" && snap.shows.length === 280, { per: per(asked), shows: snap.shows.length });
  }
  {
    const { agent, asked } = paged({ [PF_LIST]: 3, [PF_ITEM]: 200 });
    const snap = await R.refreshPopfeedSnapshot(agent, DID);
    check("a full last page still goes on (200 items: 100, 100, then an empty one)", per(asked) === "1,3,1" && snap.shows.length === 200, { per: per(asked), shows: snap.shows.length });
  }
  R.resetSources();
}

console.log("the stored snapshot");
{
  R.resetSources();
  const pds = seeded();
  const stored = new Map<string, unknown>();
  const backend = { get: (d: string) => (stored.get(d) as never) ?? null, set: (d: string, s: unknown) => void stored.set(d, JSON.parse(JSON.stringify(s))), delete: (d: string) => void stored.delete(d) };
  R.setPopfeedSnapshotBackend(backend);
  check("none at first, stale", R.popfeedSnapshot(DID) === null && R.snapshotIsStale(null));
  const s = await R.refreshPopfeedSnapshot(pds.agent, DID);
  check("4 shelf shows and 1 rating stored", s.shows.length === 4 && s.ratings.length === 1, s);
  const sample = [{ seasonNumber: 2, episodeNumber: 1 }, { seasonNumber: 1, episodeNumber: 3 }, { seasonNumber: 1, episodeNumber: 1 }, { seasonNumber: 1, episodeNumber: 2 }, { seasonNumber: 1, episodeNumber: 5 }, { seasonNumber: 0, episodeNumber: 1 }];
  const enc = R.encodeEpisodes(sample);
  check("episodes stored as ranges, and read back", enc === "0:1;1:1-3,5;2:1" && R.decodeEpisodes(enc).map((e) => `${e.seasonNumber}x${e.episodeNumber}`).sort().join() === sample.map((e) => `${e.seasonNumber}x${e.episodeNumber}`).sort().join(), enc);
  check("fresh for an hour", !R.snapshotIsStale(s, s.checkedAt + 59 * 60_000) && R.snapshotIsStale(s, s.checkedAt + R.SNAPSHOT_TTL_MS + 1));
  const size = JSON.stringify(stored.get(DID)).length;
  check(`small (${size} bytes for 4 shows)`, size < 2000, size);
  R.resetSources();
  R.setPopfeedSnapshotBackend(backend);
  const after = C.readListRecords(pds.agent, DID);
  check("after a restart the stored snapshot is served, no Popfeed read", (await after).items.length === 5 && R.popfeedRatingsNow(DID).get("1396")?.rating === 9);
  const none = R.buildSnapshot("did:plc:x", [], [], [], Date.now());
  check("no Popfeed records: checked again only after a day", !R.snapshotIsStale(none, none.checkedAt + R.SNAPSHOT_TTL_MS + 1) && R.snapshotIsStale(none, none.checkedAt + R.SNAPSHOT_TTL_ABSENT_MS + 1));
  // A failing refresh: swallowed, the request unaffected, nothing stored.
  const broken = { ...pds.agent, com: { atproto: { repo: { listRecords: async () => { throw new Error("down"); } } } } } as unknown as Agent;
  R.resetSources();
  R.notePopfeedActivity(broken, "did:plc:broken");
  while (R.popfeedRefreshing("did:plc:broken")) await new Promise((r) => setTimeout(r, 5));
  check("a failed refresh is swallowed, nothing stored", R.popfeedSnapshot("did:plc:broken") === null);
  // At most MAX_REFRESHES at once.
  R.resetSources();
  const slow = new Pds();
  const hold: (() => void)[] = [];
  const slowAgent = { ...slow.agent, com: { atproto: { repo: { listRecords: () => new Promise((res) => hold.push(() => res({ data: { records: [] } }))) } } } } as unknown as Agent;
  for (const d of ["did:plc:a", "did:plc:b", "did:plc:c"]) R.notePopfeedActivity(slowAgent, d);
  check(`at most ${R.MAX_REFRESHES} refreshes at once`, R.popfeedRefreshing("did:plc:a") && R.popfeedRefreshing("did:plc:b") && !R.popfeedRefreshing("did:plc:c"));
  while (hold.length) hold.shift()!();
  while (R.popfeedRefreshing("did:plc:a") || R.popfeedRefreshing("did:plc:b")) {
    while (hold.length) hold.shift()!();
    await new Promise((r) => setTimeout(r, 5));
  }
  R.resetSources();
  R.setPopfeedSnapshotBackend(backend);
  process.env.TVLOG_POPFEED = "off";
  check("TVLOG_POPFEED=off: nothing of Popfeed's", R.popfeedSnapshot(DID) === null && R.popfeedListsNow(DID).items.length === 0 && R.popfeedRatingsNow(DID).size === 0);
  const r = await C.readListRecords(pds.agent, DID);
  check("...readers see tvlog's records only", r.items.length === 2, r.items.map((i) => i.uri));
  R.notePopfeedActivity(pds.agent, DID);
  check("...and the stored snapshot is dropped on the next request", !stored.has(DID) && !R.popfeedRefreshing(DID));
  delete process.env.TVLOG_POPFEED;
  R.resetSources();
}

console.log(failures === 0 ? "\nall ok" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
