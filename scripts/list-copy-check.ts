/**
 * Offline checks for the move of the shelves and custom lists from Popfeed's
 * records to tvlog's own (src/lib/lists.ts planListCopy,
 * src/lib/atproto/listCopy.ts):
 *
 *  - the copy rule: the three TV shelves always; TV shelf items at
 *    "<tmdbId>" (a duplicate merged, no episode lost); "default" lists made
 *    on/after 2026-12-07 whose items are all TV shows, items at
 *    "<listRkey>-<tmdbId>"; older or mixed lists, other media's shelves and
 *    every movie skipped; field names carried as they are;
 *  - the copy job: writes items first and the lists last, is idempotent (a
 *    re-run reads one page and writes nothing), resumable (a run cut short
 *    carries on without duplicates), and NEVER writes, changes or deletes a
 *    social.popfeed.* record;
 *  - the fallback: before the copy, readers see exactly what it will write,
 *    and reading writes nothing;
 *  - the write gate and the scope upgrade: a session granted the old
 *    (Popfeed) scope is refused with the sign-in prompt before anything is
 *    written; a new-scope, transition:generic or app-password session runs
 *    the copy once (concurrent callers share it); the API answer is 403 +
 *    reauth + X-Tvlog-Reauth.
 *
 * No network, no accounts. Run: node scripts/list-copy-check.ts (Node >= 22.18).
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

const L = await import("../src/lib/lists.ts");
const C = await import("../src/lib/atproto/listCopy.ts");
const S = await import("../src/lib/atproto/scopes.ts");
const { upstreamError } = await import("../src/lib/apiErrors.ts");
const { resetBudgets } = await import("../src/lib/atproto/writeBudget.ts");
const records = await import("../src/lib/atproto/records.ts");

const DID = "did:plc:copycheck";
const PF_LIST = L.POPFEED_LIST_COLLECTION;
const PF_ITEM = L.POPFEED_LIST_ITEM_COLLECTION;
const LIST = L.LIST_COLLECTION;
const ITEM = L.LIST_ITEM_COLLECTION;
const pfUri = (rkey: string) => `at://${DID}/${PF_LIST}/${rkey}`;
const ownUri = (rkey: string) => `at://${DID}/${LIST}/${rkey}`;

// An account as tvlog (and Popfeed itself) left it before the move.
function popfeedAccount() {
  const lists: Record<string, Record<string, unknown>> = {
    "3lcw": { $type: PF_LIST, name: "Currently Watching", listType: "currently_watching_tv_shows", authorDid: DID, createdAt: "2026-07-25T00:00:00.000Z" },
    "3lws": { $type: PF_LIST, name: "Watched Shows", listType: "watched_tv_shows", createdAt: "2026-07-25T00:00:00.000Z" },
    "3lwl": { $type: PF_LIST, name: "TV Watchlist", listType: "tv_show_watchlist", createdAt: "2026-08-15T00:00:00.000Z" },
    "3lwm": { $type: PF_LIST, name: "Watched Movies", listType: "watched_movies", createdAt: "2026-07-25T00:00:00.000Z" },
    "3lbk": { $type: PF_LIST, name: "Read", listType: "read_books", createdAt: "2026-07-25T00:00:00.000Z" },
    // tvlog's custom lists (made on/after 2026-12-07), one empty.
    "3mkids0000000": { $type: PF_LIST, name: "kids", listType: "default", tags: [], ordered: false, description: "", createdAt: "2026-12-08T01:00:00.000Z" },
    "3mempty000000": { $type: PF_LIST, name: "Empty", listType: "default", createdAt: "2026-12-08T02:00:00.000Z" },
    // A list made in Popfeed years ago (TV only, but before tvlog could).
    "3kold00000000": { $type: PF_LIST, name: "Old favourites", listType: "default", createdAt: "2024-05-01T00:00:00.000Z" },
    // A recent mixed list (a movie on it): not tvlog's, can't be shown.
    "3mmixed000000": { $type: PF_LIST, name: "Mixed", createdAt: "2026-12-08T03:00:00.000Z" },
  };
  const tv = (id: string, listRkey: string, listType: string | undefined, extra: Record<string, unknown> = {}) => ({
    $type: PF_ITEM,
    creativeWorkType: "tv_show",
    identifiers: { tmdbId: id, imdbId: `tt${id}` },
    listUri: pfUri(listRkey),
    ...(listType ? { listType } : {}),
    title: `Show ${id}`,
    posterUrl: `https://image.tmdb.org/t/p/w500/p${id}.jpg`,
    backdropUrl: `https://image.tmdb.org/t/p/original/b${id}.jpg`,
    releaseDate: "2008-01-20",
    genres: ["Drama"],
    mainCredit: "AMC",
    mainCreditRole: "network",
    addedAt: "2026-08-01T00:00:00.000Z",
    ...extra,
  });
  const items: Record<string, Record<string, unknown>> = {
    "3i01": tv("1396", "3lcw", "currently_watching_tv_shows", {
      watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1, tmdbId: "62085" }, { seasonNumber: 1, episodeNumber: 2 }],
      poster: { $type: "blob", ref: { $link: "bafy" }, mimeType: "image/jpeg", size: 1 },
    }),
    // Another client's duplicate shelf item for 1396 (older key, on Watched):
    // the first in listRecords order (newest key, 3i01) decides; episodes merge.
    "3i00": tv("1396", "3lws", "watched_tv_shows", { watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 2 }, { seasonNumber: 2, episodeNumber: 1 }] }),
    "3i02": tv("1399", "3lws", "watched_tv_shows", { watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }] }),
    "3i03": tv("66732", "3lwl", "tv_show_watchlist"),
    // The legacy id key still reads.
    "3i04": { ...tv("x", "3lwl", "tv_show_watchlist"), identifiers: { tmdbTvSeriesId: "1100" } },
    // Movies and books: never copied.
    "3i05": { ...tv("603", "3lwm", "watched_movies"), creativeWorkType: "movie" },
    "3i06": { ...tv("1", "3lbk", "read_books"), creativeWorkType: "book" },
    // A movie mis-shelved on a TV shelf: still not copied.
    "3i07": { ...tv("13", "3lwl", "tv_show_watchlist"), creativeWorkType: "movie" },
    // Custom-list items (Popfeed's own carry listType "default", tvlog's none).
    "3i08": tv("1396", "3mkids0000000", undefined, { addedAt: "2026-12-08T01:10:00.000Z" }),
    "3i09": tv("1399", "3mkids0000000", "default", { addedAt: "2026-12-08T01:11:00.000Z" }),
    "3i10": tv("1399", "3mkids0000000", undefined, { addedAt: "2026-12-08T01:05:00.000Z" }), // same show again: earliest kept
    "3i11": tv("1396", "3kold00000000", undefined),
    "3i12": tv("1396", "3mmixed000000", undefined),
    "3i13": { ...tv("550", "3mmixed000000", undefined), creativeWorkType: "movie" },
  };
  return { lists, items };
}

const keyed = (c: Record<string, Record<string, unknown>>) =>
  Object.entries(c)
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([rkey, value]) => ({ rkey, value }));

// ===========================================================================
console.log("the copy rule (planListCopy)");
const NOW = "2026-12-08T12:00:00.000Z";
{
  const { lists, items } = popfeedAccount();
  const plan = L.planListCopy(DID, keyed(lists), keyed(items), NOW);
  const listKeys = plan.lists.map((r) => r.rkey).sort();
  check(
    "lists: the three shelves at their listType keys, and the two tvlog lists at their Popfeed keys",
    listKeys.join() === "3mempty000000,3mkids0000000,currently_watching_tv_shows,tv_show_watchlist,watched_tv_shows",
    listKeys,
  );
  check("skipped: 2 other-media shelves, 1 older list, 1 mixed list", plan.skipped.otherLists === 2 && plan.skipped.olderCustomLists === 1 && plan.skipped.mixedCustomLists === 1, plan.skipped);
  const shelf = (k: string) => plan.lists.find((r) => r.rkey === k)!.value;
  check(
    "a shelf record: at.stim.tv.list, its name, listType, the Popfeed shelf's createdAt",
    shelf("currently_watching_tv_shows").$type === LIST && shelf("currently_watching_tv_shows").name === "Currently Watching" &&
      shelf("currently_watching_tv_shows").createdAt === "2026-07-25T00:00:00.000Z" && !("authorDid" in shelf("currently_watching_tv_shows")),
  );
  const kids = plan.lists.find((r) => r.rkey === "3mkids0000000")!.value;
  check("a custom list: name, listType default, createdAt kept; no empty description, no Popfeed extras", kids.name === "kids" && kids.listType === "default" && kids.createdAt === "2026-12-08T01:00:00.000Z" && Object.keys(kids).sort().join() === "$type,createdAt,listType,name", kids);

  const byKey = new Map(plan.items.map((r) => [r.rkey, r.value]));
  check(
    "items: shelf items at <tmdbId>, custom items at <listRkey>-<tmdbId>",
    [...byKey.keys()].sort().join() === "1100,1396,1399,3mkids0000000-1396,3mkids0000000-1399,66732",
    [...byKey.keys()],
  );
  const bb = byKey.get("1396")!;
  check("the first item in listRecords order decides the shelf (no duplicate item)", bb.listType === "currently_watching_tv_shows" && bb.listUri === ownUri("currently_watching_tv_shows"));
  const eps = ((bb.watchedEpisodes as { seasonNumber: number; episodeNumber: number }[]) ?? []).map((e) => `${e.seasonNumber}x${e.episodeNumber}`);
  check("the duplicate's episodes merged, none lost, none twice", eps.join() === "1x1,1x2,2x1", eps);
  check("an episode's own tmdbId kept", (bb.watchedEpisodes as { tmdbId?: string }[])[0].tmdbId === "62085");
  check(
    "field names and values as Popfeed's (identifiers, creativeWorkType, display set, addedAt)",
    bb.$type === ITEM && JSON.stringify(bb.identifiers) === JSON.stringify({ tmdbId: "1396", imdbId: "tt1396" }) && bb.creativeWorkType === "tv_show" &&
      bb.title === "Show 1396" && bb.posterUrl === "https://image.tmdb.org/t/p/w500/p1396.jpg" && String(bb.backdropUrl).includes("b1396") &&
      bb.releaseDate === "2008-01-20" && JSON.stringify(bb.genres) === '["Drama"]' && bb.mainCredit === "AMC" && bb.mainCreditRole === "network" &&
      bb.addedAt === "2026-08-01T00:00:00.000Z",
    bb,
  );
  check("no uploaded blob carried (its URL is)", !("poster" in bb) && !("backdrop" in bb));
  check("the legacy tmdbTvSeriesId item reads as tmdbId", (byKey.get("1100")!.identifiers as Record<string, string>).tmdbId === "1100");
  const k99 = byKey.get("3mkids0000000-1399")!;
  check("a custom item: on the list, no listType, no episodes, the earliest add", k99.listUri === ownUri("3mkids0000000") && !("listType" in k99) && !("watchedEpisodes" in k99) && k99.addedAt === "2026-12-08T01:05:00.000Z", k99);
  check("TV only: every copied item is a tv_show", plan.items.every((r) => r.value.creativeWorkType === "tv_show"));
  check("nothing points at a Popfeed record", plan.items.every((r) => String(r.value.listUri).startsWith(`at://${DID}/${LIST}/`)));
  check("skipped items counted (movies, book, older/mixed lists' items)", plan.skipped.items === 6, plan.skipped);

  const empty = L.planListCopy(DID, [], [], NOW);
  check("an account with nothing: the three empty shelves (the finished mark)", empty.lists.length === 3 && empty.items.length === 0 && empty.lists.every((r) => r.value.createdAt === NOW));
}

console.log("shelf items with no listType of their own (Popfeed writes it on the list only)");
{
  const { lists, items } = popfeedAccount();
  // Seen in about a third of Popfeed TV accounts: the shelf is the list's.
  items["3i20"] = tv2("2316", "3lcw", { watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }, { seasonNumber: 1, episodeNumber: 2 }] });
  items["3i21"] = tv2("1668", "3lws", { watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }] });
  items["3i22"] = tv2("4607", "3lwl");
  // On a movie shelf, or a list that isn't there: not a TV shelf item.
  items["3i23"] = tv2("4608", "3lwm");
  items["3i24"] = tv2("4609", "3lgone");
  const plan = L.planListCopy(DID, keyed(lists), keyed(items), NOW);
  const byKey = new Map(plan.items.map((r) => [r.rkey, r.value]));
  check("each is copied on its list's shelf", byKey.get("2316")?.listType === "currently_watching_tv_shows" && byKey.get("1668")?.listType === "watched_tv_shows" && byKey.get("4607")?.listType === "tv_show_watchlist", [...byKey.keys()]);
  check("with its episodes and its shelf's list URI", (byKey.get("2316")?.watchedEpisodes as unknown[]).length === 2 && byKey.get("2316")?.listUri === ownUri("currently_watching_tv_shows"));
  check("not one on a movie shelf or an unknown list", !byKey.has("4608") && !byKey.has("4609"));
  check("custom lists unchanged (no shelf item taken for a list member)", byKey.has("3mkids0000000-1396") && byKey.has("3mkids0000000-1399"));
  check("popfeedShelfType: own type first, a non-shelf own type is not overridden", L.popfeedShelfType({ listType: "watched_tv_shows", listUri: pfUri("3lwl") }, new Map([[pfUri("3lwl"), "tv_show_watchlist"]])) === "watched_tv_shows" && L.popfeedShelfType({ listType: "default", listUri: pfUri("3lwl") }, new Map([[pfUri("3lwl"), "tv_show_watchlist"]])) === undefined);
}

function tv2(id: string, listRkey: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { $type: PF_ITEM, creativeWorkType: "tv_show", identifiers: { tmdbId: id }, listUri: pfUri(listRkey), title: `Show ${id}`, addedAt: "2026-08-02T00:00:00.000Z", ...extra };
}

// ===========================================================================
// An in-memory PDS (records by collection -> rkey), recording every write.
class Pds {
  colls = new Map<string, Map<string, Record<string, unknown>>>();
  writes: string[] = [];
  failAfterBatches = Infinity;
  batches = 0;
  coll(c: string) {
    let m = this.colls.get(c);
    if (!m) this.colls.set(c, (m = new Map()));
    return m;
  }
  snapshot(c: string) {
    return JSON.stringify([...this.coll(c).entries()].sort());
  }
  agent(scope?: string | null) {
    const self = this;
    const uri = (c: string, rkey: string) => `at://${DID}/${c}/${rkey}`;
    const headers = {};
    const write = (op: string, c: string, rkey: string) => self.writes.push(`${op} ${c}/${rkey}`);
    return {
      did: DID,
      pdsUrl: new URL("https://pds.example"),
      ...(scope === undefined
        ? {}
        : { sessionManager: { getTokenInfo: async () => (scope === null ? Promise.reject(new Error("no token")) : { scope }) } }),
      com: {
        atproto: {
          repo: {
            async listRecords(p: { collection: string; limit?: number; cursor?: string }) {
              const all = [...self.coll(p.collection).entries()].sort(([a], [b]) => (a < b ? 1 : -1));
              const from = p.cursor ? all.findIndex(([k]) => k < (p.cursor as string)) : 0;
              const page = from < 0 ? [] : all.slice(from, from + (p.limit ?? 50));
              const cursor = page.length === (p.limit ?? 50) ? page[page.length - 1][0] : undefined;
              return { data: { records: page.map(([rkey, value]) => ({ uri: uri(p.collection, rkey), cid: `c-${rkey}`, value })), cursor } };
            },
            async getRecord(p: { collection: string; rkey: string }) {
              const v = self.coll(p.collection).get(p.rkey);
              if (!v) throw Object.assign(new Error("not found"), { error: "RecordNotFound" });
              return { data: { uri: uri(p.collection, p.rkey), cid: `c-${p.rkey}`, value: v } };
            },
            async createRecord(p: { collection: string; rkey?: string; record: Record<string, unknown> }) {
              const rkey = p.rkey ?? `3t${self.writes.length}`;
              if (self.coll(p.collection).has(rkey)) throw Object.assign(new Error("exists"), { error: "InvalidRequest" });
              self.coll(p.collection).set(rkey, p.record);
              write("create", p.collection, rkey);
              return { data: { uri: uri(p.collection, rkey), cid: `c-${rkey}` }, headers };
            },
            async putRecord(p: { collection: string; rkey: string; record: Record<string, unknown> }) {
              self.coll(p.collection).set(p.rkey, p.record);
              write("put", p.collection, p.rkey);
              return { data: { uri: uri(p.collection, p.rkey), cid: `c-${p.rkey}` }, headers };
            },
            async deleteRecord(p: { collection: string; rkey: string }) {
              self.coll(p.collection).delete(p.rkey);
              write("delete", p.collection, p.rkey);
              return { data: {}, headers };
            },
            async applyWrites(p: { writes: { $type: string; collection: string; rkey: string; value?: Record<string, unknown> }[] }) {
              if (self.batches >= self.failAfterBatches) throw Object.assign(new Error("connection reset"), { status: 500 });
              self.batches++;
              for (const w of p.writes) {
                if (!w.$type.endsWith("#create")) throw new Error(`unexpected ${w.$type}`);
                if (self.coll(w.collection).has(w.rkey)) throw Object.assign(new Error("exists"), { error: "InvalidRequest" });
              }
              const results = p.writes.map((w) => {
                self.coll(w.collection).set(w.rkey, w.value ?? {});
                write("create", w.collection, w.rkey);
                return { uri: uri(w.collection, w.rkey), cid: `c-${w.rkey}` };
              });
              return { data: { results }, headers };
            },
          },
        },
      },
    } as never;
  }
}
function seeded(): Pds {
  const pds = new Pds();
  const { lists, items } = popfeedAccount();
  for (const [k, v] of Object.entries(lists)) pds.coll(PF_LIST).set(k, v);
  for (const [k, v] of Object.entries(items)) pds.coll(PF_ITEM).set(k, v);
  return pds;
}

console.log("the fallback before the copy: what the copy will write, read only");
{
  resetBudgets();
  C.resetListGate();
  const pds = seeded();
  const agent = pds.agent();
  const before = await C.readListRecords(agent, DID);
  check("not copied yet", before.copied === false);
  check("nothing written by reading", pds.writes.length === 0, pds.writes);
  const watching = await records.listCurrentlyWatching(agent, DID);
  check("home Watching: from the planned records", watching.map((w) => w.tmdbId).join() === "1396", watching);
  const wl = await records.listWatchlist(agent, DID);
  check("watchlist: from the planned records", wl.map((w) => w.tmdbId).sort().join() === "1100,66732", wl);
  const st = await records.getShowListItem(agent, DID, 1396);
  check("show page: state and ticks", st?.state === "watching" && st.watchedEpisodes.length === 3, st);
  const lists = await import("../src/lib/atproto/lists.ts");
  const custom = (await import("../src/lib/listHomes.ts")).customListsOf(
    (await lists.ownListView(agent, DID, await lists.pdsPublicRecords(agent, DID))).resolved,
  );
  check("custom lists: the two tvlog lists", custom.map((l) => `${l.name}:${l.count}`).join() === "Empty:0,kids:2", custom);
  check("still nothing written", pds.writes.length === 0, pds.writes);

  console.log("the copy job");
  const pfLists = pds.snapshot(PF_LIST);
  const pfItems = pds.snapshot(PF_ITEM);
  pds.failAfterBatches = 0;
  let threw = false;
  try {
    await C.copyListsFromPopfeed(agent, DID);
  } catch {
    threw = true;
  }
  check("a failed first batch throws and leaves no list record (not 'finished')", threw && pds.coll(LIST).size === 0);
  // Cut short after the items: simulate a crash between the item batch and the list batch.
  pds.failAfterBatches = Infinity;
  const plan = L.planListCopy(DID, keyed(popfeedAccount().lists), keyed(popfeedAccount().items), NOW);
  for (const r of plan.items.slice(0, 3)) pds.coll(ITEM).set(r.rkey, r.value);
  const r1 = await C.copyListsFromPopfeed(agent, DID);
  check("resumed: done, the 3 items already there not written again", r1.status === "done" && !r1.already && r1.itemsAlreadyThere === 3 && r1.items === plan.items.length - 3, r1);
  check("every item key written exactly once (no create on an existing key)", new Set(pds.writes).size === pds.writes.length, pds.writes);
  const order = pds.writes.map((w) => w.split(" ")[1].split("/")[0]);
  check("items first, lists last", order.lastIndexOf(ITEM) < order.indexOf(LIST), order);
  check("own records = the plan", pds.coll(LIST).size === plan.lists.length && pds.coll(ITEM).size === plan.items.length);
  check("no write ever named a social.popfeed collection", pds.writes.every((w) => !w.includes("social.popfeed")), pds.writes);
  check("Popfeed records unchanged (same keys, same values)", pds.snapshot(PF_LIST) === pfLists && pds.snapshot(PF_ITEM) === pfItems);
  const n = pds.writes.length;
  const r2 = await C.copyListsFromPopfeed(agent, DID);
  check("idempotent: a re-run is 'already', writes nothing", r2.status === "done" && r2.already && pds.writes.length === n);

  const after = await C.readListRecords(agent, DID);
  const strip = (rs: { uri: string; value: Record<string, unknown> }[]) => JSON.stringify(rs.map((r) => [r.uri, r.value]).sort());
  check("readers see the same records after the copy as before it", after.copied && strip(after.items) === strip(before.items) && strip(after.lists) === strip(before.lists));
}

console.log("the write gate and the scope upgrade");
{
  // What a session from before the lists moved was granted (the Popfeed
  // list collections). PREVIOUS_* in scopes.ts has moved on since (the
  // release before follows), so it is spelled out here.
  const OLD =
    "atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:social.popfeed.feed.list repo:social.popfeed.feed.listItem";
  const OLD_SPACES =
    "atproto include:at.stim.tv.permissions repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:social.popfeed.feed.list repo:social.popfeed.feed.listItem";
  // A session signed in before the deploy: refused before anything is read or written.
  resetBudgets();
  C.resetListGate();
  const pds = seeded();
  let err: unknown = null;
  try {
    await C.ensureOwnLists(pds.agent(OLD), DID);
  } catch (e) {
    err = e;
  }
  check("old-scope session: ReauthRequiredError", err instanceof S.ReauthRequiredError);
  check("...and nothing written", pds.writes.length === 0);
  check("sessionCanWriteLists: old default/spaces no; new yes; generic yes; app password yes; unreadable token yes (PDS decides)",
    !(await C.sessionCanWriteLists(pds.agent(OLD))) && !(await C.sessionCanWriteLists(pds.agent(OLD_SPACES))) &&
      (await C.sessionCanWriteLists(pds.agent(S.PREVIOUS_OAUTH_SCOPE))) &&
      (await C.sessionCanWriteLists(pds.agent(S.OAUTH_SCOPE))) && (await C.sessionCanWriteLists(pds.agent(S.SPACES_OAUTH_SCOPE))) &&
      (await C.sessionCanWriteLists(pds.agent("atproto transition:generic"))) && (await C.sessionCanWriteLists(pds.agent())) &&
      (await C.sessionCanWriteLists(pds.agent(null))));
  let addErr: unknown = null;
  try {
    await records.addToWatchlist(pds.agent(OLD), DID, { tmdbId: 1396, title: "x" });
  } catch (e) {
    addErr = e;
  }
  check("a watchlist add from an old-scope session: refused the same way, nothing written", addErr instanceof S.ReauthRequiredError && pds.writes.length === 0);
  const res = upstreamError(addErr);
  const body = (await res.json()) as { error: string; reauth?: boolean };
  check("the API answer: 403, reauth: true, X-Tvlog-Reauth, a calm message", res.status === 403 && body.reauth === true && res.headers.get("X-Tvlog-Reauth") === "1" && /Sign in again/.test(body.error), body);
  const pdsRefusal = upstreamError(Object.assign(new Error('Missing required scope "repo:at.stim.tv.list?action=create"'), { status: 403 }));
  check("the PDS's own scope refusal gets the same answer", pdsRefusal.status === 403 && pdsRefusal.headers.get("X-Tvlog-Reauth") === "1");

  // After signing in again (new scope): the first write runs the copy, once.
  const fresh = pds.agent(S.OAUTH_SCOPE);
  await Promise.all([C.ensureOwnLists(fresh, DID), C.ensureOwnLists(fresh, DID), C.ensureOwnLists(fresh, DID)]);
  const lists = pds.writes.filter((w) => w.startsWith(`create ${LIST}/`)).length;
  check("concurrent first writes share one copy (each list written once)", lists === 5, pds.writes);
  const n = pds.writes.length;
  await C.ensureOwnLists(fresh, DID);
  check("later writes: no copy work at all", pds.writes.length === n && C.isKnownCopied(DID));
}

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
