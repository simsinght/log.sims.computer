/**
 * Offline checks for a watchlisted show that has watched episodes (what the
 * Trakt import leaves when the export has plays of a show already on the
 * watchlist; src/lib/import/importer.ts), and for the way back for a show an
 * older import moved off the watchlist:
 *  - the readers: the watchlist lists it with its episode count, the home's
 *    in-progress input (toCurrentlyWatching) takes it, the show page sees
 *    its state and ticks;
 *  - addToWatchlist (with `fromWatched`, a Watched Shows one too: Discover's
 *    season card) moves a Currently Watching item onto the watchlist in
 *    place, watchedEpisodes and every other field kept; a fully watched show
 *    stays put; a show already there is not written;
 *  - removeFromWatchlist moves an item with watched episodes back to
 *    Currently Watching instead of deleting it; one without is deleted.
 * The account's lists are tvlog's own records (at.stim.tv.list / .listItem):
 * shelves keyed by their listType, a show's shelf item keyed by its tmdbId,
 * so every move is a putRecord at the same key.
 * No network, no accounts: an in-memory PDS behind a fake agent. Run: node
 * scripts/watchlist-check.ts (Node >= 22.18). Exits non-zero on any failure.
 */
// These checks cover the one-time list copy, which runs only with the
// Popfeed read-through off (src/lib/sources; scripts/popfeed-read-check.ts).
process.env.TVLOG_POPFEED = "off";
import "./app-loader.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

globalThis.fetch = (async () => new Response("offline", { status: 503 })) as typeof fetch;

const DID = "did:plc:watchlistcheck";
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
          ops.push(`create ${p.collection}`);
          coll(p.collection).set(rkey, p.record);
          return { data: { uri: uri(p.collection, rkey), cid: `c${seq}` } };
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

const records = await import("../src/lib/atproto/records.ts");

// The shelves, at their fixed keys.
const Lcw = "currently_watching_tv_shows";
const Ltw = "tv_show_watchlist";
const Lws = "watched_tv_shows";
for (const listType of [Lcw, Ltw, Lws]) {
  coll(LIST).set(listType, { $type: LIST, listType, name: listType, createdAt: "2026-01-01T00:00:00.000Z" });
}
const eps = (...pairs: [number, number][]) => pairs.map(([s, e]) => ({ seasonNumber: s, episodeNumber: e }));
const item = (id: string, list: string, listType: string, extra: Record<string, unknown> = {}) => ({
  $type: ITEM,
  creativeWorkType: "tv_show",
  identifiers: { tmdbId: id },
  listType,
  listUri: listUri(list),
  title: `Show ${id}`,
  addedAt: "2026-01-01T00:00:00.000Z",
  ...extra,
});
// The import's result now: watchlisted, season 1 seen.
coll(ITEM).set("100", item("100", Ltw, "tv_show_watchlist", { watchedEpisodes: eps([1, 1], [1, 2]) }));
// What an older import did: moved off the watchlist into Currently Watching.
coll(ITEM).set("200", item("200", Lcw, "currently_watching_tv_shows", {
  watchedEpisodes: eps([1, 1], [1, 2], [1, 3]),
  poster: { $type: "blob", ref: { $link: "bafy" }, mimeType: "image/jpeg", size: 1 },
  posterUrl: "https://cdn.bsky.app/img/x@jpeg",
  someOtherClientField: "kept",
}));
coll(ITEM).set("300", item("300", Ltw, "tv_show_watchlist"));
coll(ITEM).set("400", item("400", Lws, "watched_tv_shows", { watchedEpisodes: eps([1, 1]) }));

console.log("readers: a watchlisted show with watched episodes");
{
  const all = [...coll(ITEM).values()].map((value) => ({ value }));
  const wl = records.toWatchlistShows(all);
  const s100 = wl.find((w) => w.tmdbId === 100);
  check("on the watchlist page, with its count", s100?.watchedEpisodes === 2, wl);
  check("a plain watchlisted show: 0", wl.find((w) => w.tmdbId === 300)?.watchedEpisodes === 0);
  const cw = records.toCurrentlyWatching(all).map((c) => c.tmdbId).sort();
  check("home in-progress input: Currently Watching + watchlisted with episodes", cw.join() === "100,200", cw);
  const st = await records.getShowListItem(agent as never, DID, 100);
  check("show page: state watchlist, ticks 1x1 1x2", st?.state === "watchlist" && st.watchedEpisodes.length === 2, st);
}

console.log("addToWatchlist: the way back");
{
  const before = coll(ITEM).get("200")!;
  const r = await records.addToWatchlist(agent as never, DID, { tmdbId: 200, title: "Show 200" });
  const after = coll(ITEM).get("200")!;
  check("a Currently Watching show moves onto the watchlist", r.state === "watchlist" && after.listType === "tv_show_watchlist" && after.listUri === listUri(Ltw), after);
  check("same record (no new item)", r.ref.uri.endsWith("/200") && [...coll(ITEM).values()].filter((v) => (v.identifiers as { tmdbId: string }).tmdbId === "200").length === 1);
  check("watchedEpisodes kept", JSON.stringify(after.watchedEpisodes) === JSON.stringify(before.watchedEpisodes));
  check(
    "poster blob and other fields kept",
    JSON.stringify(after.poster) === JSON.stringify(before.poster) && after.posterUrl === before.posterUrl && after.someOtherClientField === "kept",
  );
  check("at the top of the watchlist (addedAt now)", typeof after.addedAt === "string" && after.addedAt > "2026-06-01");
  check("the show page now reads it as watchlisted", (await records.getShowListItem(agent as never, DID, 200))?.state === "watchlist");

  ops.length = 0;
  const again = await records.addToWatchlist(agent as never, DID, { tmdbId: 200, title: "Show 200" });
  check("adding again writes nothing", again.state === "watchlist" && ops.length === 0, ops);
  const watched = await records.addToWatchlist(agent as never, DID, { tmdbId: 400, title: "Show 400" });
  check("a fully watched show stays put", watched.state === "watched" && coll(ITEM).get("400")!.listType === "watched_tv_shows" && ops.length === 0, ops);
  // Discover's season card (fromWatched): a show with a new season coming isn't finished.
  coll(ITEM).set("401", item("401", Lws, "watched_tv_shows", { watchedEpisodes: eps([1, 1], [1, 2]) }));
  const moved = await records.addToWatchlist(agent as never, DID, { tmdbId: 401, title: "Show 401", fromWatched: true });
  const m = coll(ITEM).get("401")!;
  check(
    "fromWatched: a Watched Shows item moves onto the watchlist, episodes kept",
    moved.state === "watchlist" && m.listType === "tv_show_watchlist" && (m.watchedEpisodes as unknown[]).length === 2,
    m,
  );
}

console.log("removeFromWatchlist: never loses watched episodes");
{
  ops.length = 0;
  const r = await records.removeFromWatchlist(agent as never, DID, 100);
  const i1 = coll(ITEM).get("100");
  check("with watched episodes: moved to Currently Watching, not deleted", r.removed && r.state === "watching" && i1?.listType === "currently_watching_tv_shows" && i1.listUri === listUri(Lcw), { r, i1 });
  check("its episodes kept", (i1?.watchedEpisodes as unknown[] | undefined)?.length === 2);
  const r3 = await records.removeFromWatchlist(agent as never, DID, 300);
  check("without: deleted, as before", r3.removed && r3.state === "none" && !coll(ITEM).has("300"), r3);
  const none = await records.removeFromWatchlist(agent as never, DID, 400);
  check("a show not on the watchlist: nothing", !none.removed && coll(ITEM).has("400"), none);
  check("only those writes", ops.join() === `put ${ITEM}/100,delete ${ITEM}/300`, ops);
}

console.log("home, index path: the same items as the scan");
{
  const { openStore } = await import("../src/lib/appview/store.ts");
  const { LIST_ITEM } = await import("../src/lib/appview/derive.ts");
  const { watchingInputsFromIndex } = await import("../src/lib/appview/readers.ts");
  const st = openStore(":memory:");
  const values = {
    "100": item("100", Ltw, "tv_show_watchlist", { watchedEpisodes: eps([1, 1]) }),
    "200": item("200", Lcw, "currently_watching_tv_shows", { watchedEpisodes: eps([1, 1]) }),
    "300": item("300", Ltw, "tv_show_watchlist"),
    "500": item("500", Ltw, "tv_show_watchlist", { watchedEpisodes: eps([2, 1]) }),
  };
  for (const [rkey, v] of Object.entries(values)) st.applyUpsert(DID, LIST_ITEM, rkey, `c-${rkey}`, "repo", v);
  const fromIndex = watchingInputsFromIndex(st, DID).items.map((i) => i.tmdbId);
  const fromScan = records
    .toCurrentlyWatching(Object.entries(values).sort(([a], [b]) => (a < b ? 1 : -1)).map(([, value]) => ({ value })))
    .map((i) => i.tmdbId);
  check("index and scan agree, in listRecords order", fromIndex.join() === "500,200,100" && fromIndex.join() === fromScan.join(), { fromIndex, fromScan });
}

console.log("a new watchlist add: at the show's key, nothing else written");
{
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ id: 600, name: "Show 600", first_air_date: "2020-01-01", genres: [], networks: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  ops.length = 0;
  const r = await records.addToWatchlist(agent as never, DID, { tmdbId: 600, title: "Show 600" });
  const v = coll(ITEM).get("600");
  check("put at key 600 on the watchlist shelf", r.state === "watchlist" && v?.listType === "tv_show_watchlist" && v.listUri === listUri(Ltw), v);
  check("one write (a create), no list created, no Popfeed collection touched", ops.join() === `create ${ITEM}` && coll(ITEM).has("600") && ![...data.keys()].some((c) => c.startsWith("social.popfeed")), ops);
}

console.log("show state: a Currently Watching item with no episode is none");
{
  const item = (listType: string, eps: { seasonNumber: number; episodeNumber: number }[] = []) =>
    records.toShowListItem({ uri: "at://x/at.stim.tv.listItem/105248", cid: "c", value: { creativeWorkType: "tv_show", listType, identifiers: { tmdbId: "105248" }, ...(eps.length ? { watchedEpisodes: eps } : {}) } }).state;
  check("currently watching, no watchedEpisodes (the last episode unwatched): none", item("currently_watching_tv_shows") === "none");
  check("currently watching with an episode: watching", item("currently_watching_tv_shows", [{ seasonNumber: 1, episodeNumber: 1 }]) === "watching");
  check("watchlist stays watchlist, watched stays watched", item("tv_show_watchlist") === "watchlist" && item("watched_tv_shows") === "watched");
}

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
