/**
 * Offline checks for reading Popfeed where it lives (src/lib/sources), with
 * fixture records in the shapes seen on Popfeed accounts (December 2026):
 *
 *  - shelves: a shelf item with no listType of its own (the list says), the
 *    legacy tmdbTvSeriesId key, movies left out;
 *  - the merge with tvlog's own records: a show only in Popfeed shows (cid
 *    "": never written); a show in both (an account the old copy ran for)
 *    shows once, on tvlog's shelf, with the union of the episode ticks; a
 *    show only in tvlog stays;
 *  - ratings: a season names its show by tmdbTvSeriesId, never its own
 *    tmdbId; a rating of 0 is none; a spoiler text isn't shown; the latest
 *    review of a subject; episode reviews and movies left out; "tv" is a show;
 *  - end to end over an in-memory PDS: readListRecords and getShowListItem
 *    answer the merged view, nothing is written (no copy, no Popfeed record),
 *    the presence flag the index check uses, TVLOG_POPFEED=off.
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
  // Also copied by the old flow (tvlog has it too), with a tick added in Popfeed since.
  "3i02": item("1396", "3pws", { listType: "watched_tv_shows", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }, { seasonNumber: 5, episodeNumber: 16 }] }),
  // The legacy id key.
  "3i03": { ...item("x", "3pwl", { listType: "tv_show_watchlist" }), identifiers: { tmdbTvSeriesId: "1100" } },
  // A movie on a movie shelf, and one mis-shelved on a TV shelf.
  "3i04": { ...item("603", "3pwm"), creativeWorkType: "movie" },
  "3i05": { ...item("13", "3pwl", { listType: "tv_show_watchlist" }), creativeWorkType: "movie" },
};
const keyed = (c: Record<string, Record<string, unknown>>) =>
  Object.entries(c)
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([rkey, value]) => ({ rkey, value }));

// tvlog's own: the old copy ran (shelves + Breaking Bad), and a show logged in tvlog only.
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

console.log("shelves from Popfeed records");
const pf = P.popfeedListRecords(DID, keyed(pfLists), keyed(pfItems), NOW);
const pfBy = new Map(pf.items.map((r) => [r.uri.split("/").pop(), r]));
check("the three shelves, no movie shelf", pf.lists.map((l) => l.value.listType).sort().join() === "currently_watching_tv_shows,tv_show_watchlist,watched_tv_shows", pf.lists.map((l) => l.value.listType));
check("a shelf item with no listType of its own lands on its list's shelf", pfBy.get("2316")?.value.listType === "currently_watching_tv_shows", pfBy.get("2316"));
check("the legacy tmdbTvSeriesId reads as the show", pfBy.has("1100"));
check("no movie, not even one on a TV shelf", !pfBy.has("603") && !pfBy.has("13"));
check("none is tvlog's (cid \"\")", pf.items.every((r) => r.cid === "") && pf.lists.every((r) => r.cid === ""));
check("present", P.hasPopfeedTvLists(pf) && !P.hasPopfeedTvLists(P.popfeedListRecords(DID, keyed({ "3pwm": pfLists["3pwm"] }), [], NOW)));

console.log("merged with tvlog's own");
const merged = P.mergeListSources({ lists: ownLists, items: ownItems }, pf);
const mBy = new Map(merged.items.map((r) => [r.uri.split("/").pop(), r]));
const eps = (r: { value: Record<string, unknown> } | undefined) =>
  ((r?.value.watchedEpisodes as { seasonNumber: number; episodeNumber: number }[]) ?? []).map((e) => `${e.seasonNumber}x${e.episodeNumber}`).sort().join();
check("each show once", merged.items.length === 4 && [...mBy.keys()].sort().join() === "1100,1396,2316,95396", [...mBy.keys()]);
check("a show in both: tvlog's shelf, title and record (cid) win", mBy.get("1396")?.value.listType === "currently_watching_tv_shows" && mBy.get("1396")?.value.title === "Mine 1396" && mBy.get("1396")?.cid === "c1396");
check("a show in both: the episode ticks are the union", eps(mBy.get("1396")) === "1x1,1x2,5x16", eps(mBy.get("1396")));
check("a Popfeed-only show is there, unwritten", mBy.get("2316")?.cid === "" && eps(mBy.get("2316")) === "1x1,1x2");
check("a tvlog-only show stays", mBy.get("95396")?.cid === "c95396");
check("the shelves once each (tvlog's)", merged.lists.length === 3 && merged.lists.every((l) => l.cid === "c"));
check("tvlog's own records are not changed by the merge", eps(ownItems[0]) === "1x1,1x2");
const noOwn = P.mergeListSources({ lists: [], items: [] }, pf);
check("an account with nothing in tvlog: Popfeed's shelves and shows", noOwn.lists.length === 3 && noOwn.items.length === 3);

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
check("the review text, marked as Popfeed's", ratings.get("1396")?.review === "a review" && ratings.get("1396")?.source === "popfeed");
check("a season rating carries no season title as the show's", ratings.get("1396-s2")?.title === null, ratings.get("1396-s2")?.title);
check("a rating of 0 is none", !ratings.has("1100"));
check("a spoiler text isn't shown, its stars are", ratings.get("66732")?.rating === 7 && ratings.get("66732")?.review === null);
check("the latest review of a subject", ratings.get("1399")?.rating === 7);
check("'tv' is a show", ratings.get("95396")?.rating === 10);

// --- end to end over an in-memory PDS ------------------------------------
console.log("end to end (in-memory PDS)");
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
    const fail = (op: string) => async (p: { collection?: string }) => {
      self.writes.push(`${op} ${p.collection ?? ""}`);
      throw new Error("no writes expected");
    };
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
            createRecord: fail("create"),
            putRecord: fail("put"),
            deleteRecord: fail("delete"),
            applyWrites: fail("applyWrites"),
          },
        },
      },
    } as unknown as Agent;
  }
}
{
  const pds = new Pds();
  for (const [k, v] of Object.entries(pfLists)) pds.coll(PF_LIST).set(k, v);
  for (const [k, v] of Object.entries(pfItems)) pds.coll(PF_ITEM).set(k, v);
  for (const l of ownLists) pds.coll(L.LIST_COLLECTION).set(l.uri.split("/").pop()!, l.value);
  for (const it of ownItems) pds.coll(L.LIST_ITEM_COLLECTION).set(it.uri.split("/").pop()!, it.value);
  pds.coll(P.POPFEED_REVIEW_COLLECTION).set("3r01", review("3r01", { creativeWorkType: "tv_show", identifiers: { tmdbId: "1396" }, rating: 9 }).value);

  check("not known before the first read", R.popfeedListsPresent(DID) === undefined);
  const r = await C.readListRecords(pds.agent, DID);
  check("readListRecords: the merged view", r.items.length === 4 && r.copied === true, r.items.map((i) => i.uri));
  check("then known present (the index check sends list reads to the PDS)", R.popfeedListsPresent(DID) === true);
  const bb = await records.getShowListItem(pds.agent, DID, 1396);
  check("getShowListItem: tvlog's record, the union of ticks", bb?.cid === "c1396" && bb.watchedEpisodes.length === 3 && bb.state === "watching", bb);
  const office = await records.getShowListItem(pds.agent, DID, 2316);
  check("getShowListItem: a Popfeed-only show, watching, unwritten", office?.cid === "" && office.state === "watching" && office.watchedEpisodes.length === 2, office);
  await C.ensureOwnLists(pds.agent, DID);
  check("the list-write gate copies nothing", pds.writes.length === 0, pds.writes);
  const rt = await R.popfeedRatingsOf(pds.agent, DID);
  check("ratings read from the account's reviews", rt.get("1396")?.rating === 9);
  check("nothing written at all", pds.writes.length === 0, pds.writes);

  const before = pds.reads.length;
  await C.readListRecords(pds.agent, DID);
  check("Popfeed's records are cached (a second read lists tvlog's only)", pds.reads.slice(before).every((c) => !c.startsWith("social.popfeed")), pds.reads.slice(before));

  process.env.TVLOG_POPFEED = "off";
  check("TVLOG_POPFEED=off: no Popfeed, presence false", R.popfeedListsPresent(DID) === false && (await R.popfeedLists(pds.agent, DID)).items.length === 0);
  delete process.env.TVLOG_POPFEED;
}

console.log(failures === 0 ? "\nall ok" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
