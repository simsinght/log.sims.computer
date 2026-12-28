/**
 * Offline checks for custom lists (src/lib/lists.ts, src/lib/atproto/lists.ts,
 * the Trakt import's custom-list phase in src/lib/import/*, and the appview
 * readers):
 *
 *  - naming and validation (normalized, capped, no two lists one name);
 *  - the records' shapes (at.stim.tv.list with listType "default"; items
 *    with no listType, keyed "<listRkey>-<tmdbId>") and the shelf/custom
 *    split: the shelf machinery
 *    (watchlist, the show's shelf item, the importer's shelf phases) never
 *    sees or moves a custom list's item;
 *  - the app's writes: create, rename, add (idempotent), remove, delete (items
 *    first), the limits;
 *  - the import: custom Trakt lists become lists (movies, people left out and
 *    counted; a season/episode taken as its show; movie-only lists not made),
 *    nothing non-TV is ever written, and a re-import (lists only, then
 *    everything) writes no duplicate list, item or log;
 *  - the appview: the index readers answer exactly what the PDS readers do.
 *
 * No network, no accounts: an in-memory repo behind a fake agent, a stub
 * TMDB fetch, an in-memory store. Run: node scripts/lists-check.ts
 * (Node >= 22.18). Exits non-zero on any failure.
 */
import "./app-loader.ts";
import type { Source } from "../src/lib/import/source.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

// --- stub TMDB: /tv/{id} answers a show (id 999: no poster) -------------------
globalThis.fetch = (async (input: unknown) => {
  const url = new URL(String(input));
  const id = Number(url.pathname.split("/").pop());
  if (!url.pathname.includes("/tv/")) return new Response("{}", { status: 404 });
  return new Response(
    JSON.stringify({
      id,
      name: `Show ${id}`,
      first_air_date: "2010-01-01",
      poster_path: id === 999 ? null : `/p${id}.jpg`,
      genres: [{ name: "Drama" }],
      networks: [{ name: "Net" }],
      number_of_episodes: 100,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}) as typeof fetch;

const L = await import("../src/lib/lists.ts");
const records = await import("../src/lib/atproto/records.ts");
const lists = await import("../src/lib/atproto/lists.ts");
const LH = await import("../src/lib/listHomes.ts");
// The owner's view across every home (the fake agent has no spaces: the
// public home only), without the `home` label the index readers don't add.
type Ag = Parameters<typeof lists.pdsPublicRecords>[0];
const ownView = async (agent: Ag) => (await lists.ownListView(agent, DID, await lists.pdsPublicRecords(agent, DID))).resolved;
const unlabel = <T extends { home?: unknown }>(x: T) => {
  const { home: _home, ...rest } = x;
  void _home;
  return rest;
};
const getMemberships = async (agent: Ag, _did: string, tmdbId: number) => LH.membershipsOf(await ownView(agent), tmdbId);
const getCustomList = async (agent: Ag, _did: string, rkey: string) => {
  const d = LH.customListOf(await ownView(agent), rkey);
  return d ? unlabel(d) : null;
};
const getCustomLists = async (agent: Ag, _did?: string) => (LH.customListsOf(await ownView(agent))).map(unlabel);
const { parseExport } = await import("../src/lib/import/parse.ts");
const { computePlan, executeImport, planPoints } = await import("../src/lib/import/importer.ts");
const { indexExistingItems } = await import("../src/lib/import/records.ts");
const { openStore } = await import("../src/lib/appview/store.ts");
const readers = await import("../src/lib/appview/readers.ts");
const { resetBudgets } = await import("../src/lib/atproto/writeBudget.ts");
// The write gate remembers per process which accounts' lists have moved;
// each fresh in-memory repo below is a new account state for the same DID.
const { resetSources } = await import("../src/lib/sources/read.ts");
const { resetShelvesKnown } = await import("../src/lib/atproto/listCopy.ts");

const DID = "did:plc:listscheck";
const LIST = L.LIST_COLLECTION;
const ITEM = L.LIST_ITEM_COLLECTION;
const LOG = "at.stim.tv.log";

// --- an in-memory repo ----------------------------------------------------------
const B32 = "234567abcdefghijklmnopqrstuvwxyz";
let seq = 0;
function tid(): string {
  let n = ++seq;
  let s = "";
  for (let i = 0; i < 11; i++) {
    s = B32[n % 32] + s;
    n = Math.floor(n / 32);
  }
  return `3m${s}`;
}
class Repo {
  colls = new Map<string, Map<string, Record<string, unknown>>>();
  ops: string[] = [];
  coll(c: string) {
    let m = this.colls.get(c);
    if (!m) this.colls.set(c, (m = new Map()));
    return m;
  }
  values(c: string) {
    return [...this.coll(c).values()];
  }
  agent() {
    const self = this;
    const uri = (c: string, rkey: string) => `at://${DID}/${c}/${rkey}`;
    return {
      did: DID,
      pdsUrl: new URL("https://pds.example"),
      com: {
        atproto: {
          repo: {
            async listRecords(p: { collection: string; limit?: number; cursor?: string }) {
              const all = [...self.coll(p.collection).entries()].sort(([a], [b]) => (a < b ? 1 : -1));
              const from = p.cursor ? all.findIndex(([k]) => k < (p.cursor as string)) : 0;
              const page = from < 0 ? [] : all.slice(from, from + (p.limit ?? 50));
              const cursor = page.length === (p.limit ?? 50) ? page[page.length - 1][0] : undefined;
              return {
                data: { records: page.map(([rkey, value]) => ({ uri: uri(p.collection, rkey), cid: `c-${rkey}`, value })), cursor },
              };
            },
            async getRecord(p: { collection: string; rkey: string }) {
              const v = self.coll(p.collection).get(p.rkey);
              if (!v) throw Object.assign(new Error("not found"), { error: "RecordNotFound" });
              return { data: { uri: uri(p.collection, p.rkey), cid: `c-${p.rkey}`, value: v } };
            },
            async createRecord(p: { collection: string; rkey?: string; record: Record<string, unknown> }) {
              const rkey = p.rkey ?? tid();
              self.coll(p.collection).set(rkey, p.record);
              self.ops.push(`create ${p.collection}`);
              return { data: { uri: uri(p.collection, rkey), cid: `c-${rkey}` }, headers: {} };
            },
            async putRecord(p: { collection: string; rkey: string; record: Record<string, unknown> }) {
              self.coll(p.collection).set(p.rkey, p.record);
              self.ops.push(`put ${p.collection}`);
              return { data: { uri: uri(p.collection, p.rkey), cid: `c-${p.rkey}` }, headers: {} };
            },
            async deleteRecord(p: { collection: string; rkey: string }) {
              self.coll(p.collection).delete(p.rkey);
              self.ops.push(`delete ${p.collection}`);
              return { data: {}, headers: {} };
            },
            async applyWrites(p: { writes: { $type: string; collection: string; rkey?: string; value?: Record<string, unknown> }[] }) {
              const results = p.writes.map((w) => {
                const rkey = w.rkey ?? tid();
                if (w.$type.endsWith("#delete")) {
                  self.coll(w.collection).delete(rkey);
                  self.ops.push(`delete ${w.collection}`);
                  return {};
                }
                self.coll(w.collection).set(rkey, w.value ?? {});
                self.ops.push(`create ${w.collection}`);
                return { uri: uri(w.collection, rkey), cid: `c-${rkey}` };
              });
              return { data: { results }, headers: {} };
            },
          },
        },
      },
    };
  }
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asAgent = (r: Repo) => r.agent() as any;

// ===============================================================================
console.log("naming and validation");
{
  const v = L.validateListName("  Comfort   shows ");
  check("whitespace collapsed and trimmed", v.ok && v.name === "Comfort shows", v);
  check("empty refused", !L.validateListName("   ").ok && !L.validateListName(undefined).ok);
  check("at the cap ok", L.validateListName("x".repeat(L.LIST_NAME_MAX)).ok);
  check("past the cap refused", !L.validateListName("x".repeat(L.LIST_NAME_MAX + 1)).ok);
  check("a taken name refused, case-insensitively", !L.validateListName("comfort SHOWS", ["Comfort shows"]).ok);
  check("clampListName cuts an import's long name to the cap", L.clampListName("y".repeat(150)).length === L.LIST_NAME_MAX);
  check("limits: 50 lists, 500 shows a list", L.MAX_CUSTOM_LISTS === 50 && L.MAX_LIST_ITEMS === 500);
}

console.log("record shapes and the shelf/custom split");
{
  const list = L.customListRecord("Comfort", "2026-12-01T00:00:00.000Z");
  check(
    "list: at.stim.tv.list, listType default (Popfeed's value), name, createdAt and nothing else",
    list.$type === LIST && LIST === "at.stim.tv.list" && list.listType === "default" && list.name === "Comfort" &&
      list.createdAt === "2026-12-01T00:00:00.000Z" && Object.keys(list).sort().join() === "$type,createdAt,listType,name",
    list,
  );
  check(
    "keys: a shelf list by its listType, a shelf item by tmdbId, a custom item by list + show",
    L.shelfListRkey("tv_show_watchlist") === "tv_show_watchlist" && L.shelfItemRkey(1396) === "1396" &&
      L.customItemRkey("3mabc", 1396) === "3mabc-1396",
  );
  const item = L.customListItemRecord("at://x/l/1", { tmdbId: 1396, title: "BB", posterUrl: "https://img/p.jpg", imdbId: "tt1" }, "2026-12-01T00:00:00.000Z");
  check(
    "item: TV show, listUri, no listType, no watchedEpisodes",
    item.creativeWorkType === "tv_show" && item.listUri === "at://x/l/1" && !("listType" in item) && !("watchedEpisodes" in item) &&
      (item.identifiers as Record<string, string>).tmdbId === "1396" && (item.identifiers as Record<string, string>).imdbId === "tt1",
    item,
  );
  check("custom list records: default or no listType", L.isCustomListRecord({ listType: "default" }) && L.isCustomListRecord({}) && L.isCustomListRecord({ listType: "" }));
  check(
    "not custom: the shelves, other media's lists",
    !L.isCustomListRecord({ listType: "tv_show_watchlist" }) && !L.isCustomListRecord({ listType: "watched_movies" }) && !L.isCustomListRecord({ listType: "read_books" }),
  );
  check("a custom item is no shelf item", !L.isShelfItem(item) && L.isShelfItem({ ...item, listType: "tv_show_watchlist" }));
  check("records.matchesWork ignores a custom item", !records.matchesWork(item, "1396") && records.matchesWork({ ...item, listType: "watched_tv_shows" }, "1396"));
  check("records.pickShowItem ignores a custom item", records.pickShowItem([{ value: item }], 1396) === null);
  check("not on the watchlist page", records.toWatchlistShows([{ value: item }]).length === 0);
  check("not in the Watching grid", records.toCurrentlyWatching([{ value: item }]).length === 0);
  check(
    "the importer's shelf index leaves it out",
    indexExistingItems([{ uri: "at://x/i/1", cid: "c", value: item }]).size === 0,
  );
  check(
    "a movie on a custom list is never one of its shows",
    L.listShowsOf([{ uri: "u", value: { ...item, creativeWorkType: "movie" } }], "at://x/l/1").length === 0,
  );
}

// ===============================================================================
console.log("app writes (src/lib/atproto/lists.ts)");
{
  const repo = new Repo();
  const agent = asAgent(repo);
  // A shelf: show 999 is on the watchlist already (the account's lists have
  // moved: its own shelf records exist).
  repo.coll(LIST).set("tv_show_watchlist", L.shelfListRecord("tv_show_watchlist", "2026-01-01T00:00:00.000Z"));
  repo.coll(ITEM).set("999", {
    $type: ITEM, creativeWorkType: "tv_show", identifiers: { tmdbId: "999" }, listType: "tv_show_watchlist",
    listUri: `at://${DID}/${LIST}/tv_show_watchlist`, title: "Show 999", addedAt: "2026-01-01T00:00:00.000Z",
  });

  const a = await lists.createList(agent, DID, "  Comfort  ");
  check("create: normalized name, a TID rkey", a.name === "Comfort" && lists.isListRkey(a.rkey), a);
  let refused: unknown = null;
  try {
    await lists.createList(agent, DID, "comfort");
  } catch (err) {
    refused = err;
  }
  check("create: a second 'comfort' refused (400)", refused instanceof lists.ListError && (refused as { status: number }).status === 400);

  check("add: written", (await lists.addShowToList(agent, DID, a.rkey, { tmdbId: 1396, title: "BB" })).added);
  check("add again: nothing written", !(await lists.addShowToList(agent, DID, a.rkey, { tmdbId: 1396, title: "BB" })).added);
  await lists.addShowToList(agent, DID, a.rkey, { tmdbId: 999, title: "Show 999" });
  const items = repo.values(ITEM).filter((v) => v.listUri === a.uri);
  check("two items on the list, display from TMDB", items.length === 2 && items.some((v) => v.posterUrl === "https://image.tmdb.org/t/p/w500/p1396.jpg"), items);
  check("items keyed <listRkey>-<tmdbId>", repo.coll(ITEM).has(`${a.rkey}-1396`) && repo.coll(ITEM).has(`${a.rkey}-999`));
  const wl = repo.coll(ITEM).get("999")!;
  check("the watchlist item was not touched", wl.listType === "tv_show_watchlist" && wl.listUri === `at://${DID}/${LIST}/tv_show_watchlist`);
  check("the show's shelf item is still the watchlist one", (await records.getShowListItem(agent, DID, 999))?.state === "watchlist");
  check("a show only on a custom list has no shelf item", (await records.getShowListItem(agent, DID, 1396)) === null);

  // Adding 1396 to the watchlist makes a new shelf item; the list keeps its own.
  const before = repo.values(ITEM).length;
  const added = await records.addToWatchlist(agent, DID, { tmdbId: 1396, title: "BB" });
  check(
    "watchlist add beside a custom item: a new shelf item, list item kept",
    added.state === "watchlist" && repo.values(ITEM).length === before + 1 && repo.values(ITEM).filter((v) => v.listUri === a.uri).length === 2,
  );

  const b = await lists.createList(agent, DID, "Later");
  await lists.addShowToList(agent, DID, b.rkey, { tmdbId: 1396, title: "BB" });
  const m = await getMemberships(agent, DID, 1396);
  check("a show on two lists; memberships by name", m.map((x) => `${x.name}:${x.has}:${x.count}`).join() === "Comfort:true:2,Later:true:1", m);

  const ren = await lists.renameList(agent, DID, a.rkey, "Cozy");
  const renamed = repo.coll(LIST).get(a.rkey)!;
  check("rename: name changed, the rest kept", ren.name === "Cozy" && renamed.listType === "default" && renamed.createdAt !== undefined);
  let clash: unknown = null;
  try {
    await lists.renameList(agent, DID, a.rkey, "later");
  } catch (err) {
    clash = err;
  }
  check("rename onto another list's name refused", clash instanceof lists.ListError);
  let shelf: unknown = null;
  try {
    await lists.renameList(agent, DID, "tv_show_watchlist", "Mine");
  } catch (err) {
    shelf = err;
  }
  check("a shelf is not a custom list (404)", shelf instanceof lists.ListError && (shelf as { status: number }).status === 404);

  const rm = await lists.removeShowFromList(agent, DID, a.rkey, 999);
  check("remove: one item gone, the watchlist item kept", rm.removed === 1 && repo.coll(ITEM).has("999") && !repo.coll(ITEM).has(`${a.rkey}-999`));

  const detail = await getCustomList(agent, DID, a.rkey);
  check("the list page's read: name, one show", detail?.name === "Cozy" && detail.shows.map((s) => s.tmdbId).join() === "1396", detail);

  const del = await lists.deleteList(agent, DID, a.rkey);
  check(
    "delete: its items, then the list; the other list untouched",
    del.itemsDeleted === 1 && !repo.coll(LIST).has(a.rkey) && repo.values(ITEM).every((v) => v.listUri !== a.uri) &&
      repo.values(ITEM).some((v) => v.listUri === b.uri),
  );
  const order = repo.ops.slice(-2);
  check("delete order: item before list", order.join() === `delete ${ITEM},delete ${LIST}`, order);

  // The list cap.
  resetSources();
  resetShelvesKnown();
  const full = new Repo();
  for (let i = 0; i < L.MAX_CUSTOM_LISTS; i++) full.coll(LIST).set(tid(), L.customListRecord(`L${i}`, "2026-01-01T00:00:00.000Z"));
  let capped: unknown = null;
  try {
    await lists.createList(asAgent(full), DID, "One more");
  } catch (err) {
    capped = err;
  }
  check(`the ${L.MAX_CUSTOM_LISTS + 1}st list is refused (409)`, capped instanceof lists.ListError && (capped as { status: number }).status === 409);

  // The appview's answers equal the PDS's.
  console.log("appview index = PDS");
  const s = openStore(":memory:");
  for (const c of [LIST, ITEM]) for (const [rkey, value] of repo.coll(c)) s.applyUpsert(DID, c, rkey, `c-${rkey}`, "repo", value);
  const pdsLists = await getCustomLists(agent, DID);
  const ixLists = readers.customListsFromIndex(s, DID);
  check("custom lists: index = PDS", JSON.stringify(ixLists) === JSON.stringify(pdsLists) && ixLists.length === 1, { ixLists, pdsLists });
  check(
    "one list: index = PDS",
    JSON.stringify(readers.customListFromIndex(s, DID, b.rkey)) === JSON.stringify(await getCustomList(agent, DID, b.rkey)),
  );
  check("a shelf by rkey is no custom list (index)", readers.customListFromIndex(s, DID, "tv_show_watchlist") === null);
  const custom = s.customListItemRecords(DID);
  check("index: shelf items are not custom-list items", custom.length === 1 && custom.every((r) => !L.isShelfListType(r.value.listType)), custom.length);
  const only = [...repo.coll(ITEM).entries()].find(([, v]) => v.listUri === b.uri)![0];
  s.applyDelete(DID, ITEM, only);
  check("index: a deleted item leaves the list", readers.customListsFromIndex(s, DID)[0]?.count === 0);
}

// ===============================================================================
console.log("Trakt import of custom lists");
{
  const show = (tmdb: number, title: string, extra: Record<string, unknown> = {}) => ({ type: "show", show: { title, ids: { tmdb, imdb: `tt${tmdb}` } }, ...extra });
  const movie = (tmdb: number) => ({ type: "movie", movie: { title: `M${tmdb}`, ids: { tmdb } } });
  const files: Record<string, unknown> = {
    "watched-history-1.json": [
      { watched_at: "2025-01-05T20:00:00.000Z", type: "episode", show: { ids: { tmdb: 1396 }, title: "Show 1396" }, episode: { ids: { tmdb: 62085 }, season: 1, number: 1 } },
      { watched_at: "2025-01-06T20:00:00.000Z", type: "movie", movie: { ids: { tmdb: 603 }, title: "M" } },
    ],
    "lists-watchlist.json": [
      { type: "movie", movie: { ids: { tmdb: 680 } }, listed_at: "2024-01-01T00:00:00.000Z" },
      { type: "show", show: { ids: { tmdb: 1399 }, title: "Show 1399" }, listed_at: "2024-01-02T00:00:00.000Z" },
    ],
    "lists-lists.json": [
      { name: "My Shows", privacy: "private", ids: { trakt: 11, slug: "my-shows" } },
      { name: "Films", privacy: "public", ids: { trakt: 12, slug: "films" } },
    ],
    "lists-list-11-my-shows.json": [
      show(1396, "Show 1396", { rank: 1, listed_at: "2024-02-01T00:00:00.000Z" }),
      movie(550),
      { type: "episode", rank: 3, listed_at: "2024-02-03T00:00:00.000Z", show: { title: "Show 1100", ids: { tmdb: 1100 } }, episode: { season: 2, number: 3, ids: {} } },
      show(1396, "Show 1396", { rank: 4 }),
      { type: "person", person: { name: "P", ids: { tmdb: 5 } } },
    ],
    "lists-list-12-films.json": [movie(13), movie(14)],
  };
  const source: Source = { listEntries: () => Object.keys(files), read: (n) => JSON.stringify(files[n]) };
  const parsed = parseExport(source, source.listEntries());
  const [mine, films] = parsed.customLists;
  check("two Trakt lists, named from lists-lists.json", parsed.customLists.length === 2 && mine.name === "My Shows" && films.name === "Films");
  check(
    "My Shows: 2 shows (the episode stands for its show, the repeat once), 1 movie, 1 person",
    mine.shows.map((s) => s.tmdbId).join() === "1396,1100" && mine.movies === 1 && mine.mappedToShow === 1 && mine.other === 1 && mine.privacy === "private",
    mine,
  );
  check("Films: no shows, 2 movies", films.shows.length === 0 && films.movies === 2);
  check("moviesSkipped counts the lists' movies", parsed.moviesSkipped.lists === 3 && parsed.moviesSkipped.watchlist === 1);

  resetSources();
  resetShelvesKnown();
  const repo = new Repo();
  const agent = asAgent(repo);
  const plan = await computePlan(agent, DID, parsed);
  const lc = plan.counts.lists;
  check(
    "plan: 1 list to make with 2 shows; the movie-only list not made; 1 private",
    lc.found === 2 && lc.withShows === 1 && lc.toCreate === 1 && lc.showsToAdd === 2 && lc.moviesOnly === 1 && lc.private === 1 && lc.movies === 3,
    lc,
  );
  check("planPoints(lists) = 3 creates", planPoints(plan, "lists") === 9);

  resetBudgets();
  const r1 = await executeImport(agent, DID, plan, { scope: "lists" });
  check("lists only: 1 list, 2 shows, no plays, no watchlist", r1.listsCreated === 1 && r1.listShowsWritten === 2 && r1.watchesWritten === 0 && r1.watchlistWritten === 0, r1);
  check("lists only: no log and no shelf item written", repo.values(LOG).length === 0 && repo.values(ITEM).every((v) => !("listType" in v)));
  const made = repo.values(LIST).filter((v) => !L.isShelfListType(v.listType));
  check("the list: a custom list, the Trakt name", made.length === 1 && made[0].name === "My Shows" && made[0].listType === "default", made);
  check("the shelves (made at the first list write) are the three, nothing else", repo.values(LIST).filter((v) => L.isShelfListType(v.listType)).length === 3);
  const listItems = repo.values(ITEM);
  check(
    "its items: TV shows with TMDB display and Trakt's listed_at",
    listItems.length === 2 && listItems.every((v) => v.creativeWorkType === "tv_show") &&
      listItems.find((v) => (v.identifiers as Record<string, string>).tmdbId === "1396")?.addedAt === "2024-02-01T00:00:00.000Z",
    listItems,
  );

  // The owner re-uploads the same export: the lists are there already.
  const plan2 = await computePlan(agent, DID, parsed);
  check("re-plan: nothing to add to lists", plan2.counts.lists.toCreate === 0 && plan2.counts.lists.existing === 1 && plan2.counts.lists.showsToAdd === 0 && plan2.counts.lists.showsAlready === 2, plan2.counts.lists);
  const r2 = await executeImport(agent, DID, plan2, { scope: "all" });
  check("everything: plays and watchlist written, no list/item duplicated", r2.listsCreated === 0 && r2.listShowsWritten === 0 && repo.values(LIST).filter((v) => v.listType === "default").length === 1, r2);
  const listUri = [...repo.coll(LIST).entries()].find(([, v]) => v.listType === "default")![0];
  const onList = repo.values(ITEM).filter((v) => v.listUri === `at://${DID}/${LIST}/${listUri}`);
  check(
    "the history's shelf item for 1396 is its own; the list item stayed on the list",
    onList.length === 2 && onList.every((v) => !("listType" in v)) &&
      repo.values(ITEM).some((v) => v.listType === "currently_watching_tv_shows" && (v.identifiers as Record<string, string>).tmdbId === "1396"),
  );
  const logs = repo.values(LOG).length;
  const plan3 = await computePlan(agent, DID, parsed);
  const r3 = await executeImport(agent, DID, plan3, { scope: "all" });
  check(
    "a third run writes nothing at all",
    r3.watchesWritten === 0 && r3.watchlistWritten === 0 && r3.listsCreated === 0 && r3.listShowsWritten === 0 && repo.values(LOG).length === logs,
    r3,
  );
  check(
    "nothing non-TV anywhere in the repo",
    repo.values(LOG).every((v) => v.mediaType === "tv") && repo.values(ITEM).every((v) => v.creativeWorkType === "tv_show") &&
      repo.values(LIST).every((v) => v.listType !== "watched_movies" && v.listType !== "movie_watchlist"),
  );

  // A list the account already has, named differently in case: reused.
  resetSources();
  resetShelvesKnown();
  const other = new Repo();
  other.coll(LIST).set("3labcdefghijk", L.customListRecord("my SHOWS", "2026-01-01T00:00:00.000Z"));
  other.coll(ITEM).set("3labcdefghijl", L.customListItemRecord(`at://${DID}/${LIST}/3labcdefghijk`, { tmdbId: 1100, title: "x" }, "2026-01-01T00:00:00.000Z"));
  const p4 = await computePlan(asAgent(other), DID, parsed);
  check(
    "an existing list of that name (any case) is reused; only the missing show is added",
    p4.counts.lists.toCreate === 0 && p4.counts.lists.existing === 1 && p4.counts.lists.showsToAdd === 1 && p4.listPlans[0].toAdd[0].tmdbId === 1396,
    p4.counts.lists,
  );
}

console.log("re-uploads never duplicate a list (Trakt id, then name, then the same shows)");
{
  const show = (tmdb: number) => ({ type: "show", show: { title: `Show ${tmdb}`, ids: { tmdb } }, listed_at: "2024-02-01T00:00:00.000Z" });
  const exportWith = (shows: number[], name = "TV Show Watchlist", trakt = 77, ratings = false) => {
    const files: Record<string, unknown> = {
      ...(ratings ? { "ratings-shows.json": [{ rated_at: "2026-01-01T00:00:00.000Z", rating: 8, type: "show", show: { title: "Show 1", ids: { tmdb: 1 } } }] } : {}),
      "watched-history-1.json": [],
      "lists-lists.json": [{ name, privacy: "public", ids: { trakt, slug: "tv" } }],
      [`lists-list-${trakt}-tv.json`]: shows.map(show),
    };
    const source: Source = { listEntries: () => Object.keys(files), read: (n) => JSON.stringify(files[n]) };
    return parseExport(source, source.listEntries());
  };
  const customLists = (r: Repo) => [...r.coll(LIST).entries()].filter(([, v]) => v.listType === "default");
  const itemsOn = (r: Repo, rkey: string) => r.values(ITEM).filter((v) => v.listUri === `at://${DID}/${LIST}/${rkey}`);
  const rename = (r: Repo, rkey: string, name: string) => r.coll(LIST).set(rkey, { ...r.coll(LIST).get(rkey)!, name });

  resetSources();
  resetShelvesKnown();
  const repo = new Repo();
  const agent = asAgent(repo);
  resetBudgets();
  await executeImport(agent, DID, await computePlan(agent, DID, exportWith([1, 2, 3])), { scope: "all" });
  const [[rk, made]] = customLists(repo);
  check("a created list stores its Trakt id (importedFrom)", JSON.stringify(made.importedFrom) === '{"service":"trakt","id":"77"}', made);

  // The owner renames it, then re-uploads the same export (ratings new or not).
  rename(repo, rk, "TV Show Watchlist (trakt)");
  const same = await computePlan(agent, DID, exportWith([1, 2, 3], undefined, undefined, true));
  check("renamed, same export (now with ratings): matched by its Trakt id, nothing to create or add", same.counts.lists.toCreate === 0 && same.counts.lists.existing === 1 && same.counts.lists.showsToAdd === 0 && same.counts.ratings.toCreate === 1, { lists: same.counts.lists, ratings: same.counts.ratings });
  await executeImport(agent, DID, same, { scope: "all" });
  check("...one list, three items; the rating written", customLists(repo).length === 1 && itemsOn(repo, rk).length === 3 && repo.coll("at.stim.tv.rating").size === 1);

  // A newer export: the same Trakt list with one more show.
  const newer = await computePlan(agent, DID, exportWith([1, 2, 3, 4]));
  await executeImport(agent, DID, newer, { scope: "all" });
  check("renamed, newer export: only the new show goes on the same list", customLists(repo).length === 1 && itemsOn(repo, rk).length === 4, newer.counts.lists);

  // A list from before ids were stored (the Popfeed copy, then renamed): no
  // id, other name, the same shows.
  resetSources();
  resetShelvesKnown();
  const old = new Repo();
  old.coll(LIST).set("3n45bfi7ek726", L.customListRecord("TV Show Watchlist (trakt)", "2026-12-08T06:56:19.081Z"));
  for (const id of [1, 2, 3]) old.coll(ITEM).set(`3n45bfi7ek726-${id}`, L.customListItemRecord(`at://${DID}/${LIST}/3n45bfi7ek726`, { tmdbId: id, title: "x" }, "2026-01-01T00:00:00.000Z"));
  const oldAgent = asAgent(old);
  resetBudgets();
  const pOld = await computePlan(oldAgent, DID, exportWith([1, 2, 3]));
  check("pre-id list, renamed, same shows: matched by its shows, not created again", pOld.counts.lists.toCreate === 0 && pOld.counts.lists.existing === 1 && pOld.listPlans[0].uri?.endsWith("/3n45bfi7ek726") === true, pOld.counts.lists);
  check("...and it will get the Trakt id stored", pOld.listPlans[0].tagValue !== undefined && pOld.listPlans[0].traktId === "77");
  await executeImport(oldAgent, DID, pOld, { scope: "lists" });
  check("...stored, the record's other fields kept", JSON.stringify(old.coll(LIST).get("3n45bfi7ek726")!.importedFrom) === '{"service":"trakt","id":"77"}' && old.coll(LIST).get("3n45bfi7ek726")!.name === "TV Show Watchlist (trakt)" && customLists(old).length === 1);
  const pOld2 = await computePlan(oldAgent, DID, exportWith([1, 2, 3, 5]));
  check("...so a newer export with a changed list still finds it (by id)", pOld2.counts.lists.toCreate === 0 && pOld2.counts.lists.showsToAdd === 1 && pOld2.listPlans[0].uri?.endsWith("/3n45bfi7ek726") === true);

  // Two lists with the same shows: no guess, a new list (as before).
  resetSources();
  resetShelvesKnown();
  const two = new Repo();
  for (const rkey of ["3laaaaaaaaaa2", "3laaaaaaaaaa3"]) {
    two.coll(LIST).set(rkey, L.customListRecord(`Other ${rkey}`, "2026-01-01T00:00:00.000Z"));
    for (const id of [1, 2, 3]) two.coll(ITEM).set(`${rkey}-${id}`, L.customListItemRecord(`at://${DID}/${LIST}/${rkey}`, { tmdbId: id, title: "x" }, "2026-01-01T00:00:00.000Z"));
  }
  const pTwo = await computePlan(asAgent(two), DID, exportWith([1, 2, 3]));
  check("two lists hold the same shows: not matched by shows (ambiguous), made new", pTwo.counts.lists.toCreate === 1);
  // Different shows and a different name: a genuinely new list.
  check("a different list stays different", (await computePlan(oldAgent, DID, exportWith([9], "Foreign Movies", 78))).counts.lists.toCreate === 1);
}

console.log(failures === 0 ? "\nall ok" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
