/**
 * Offline checks for removing an account's movie records
 * (src/lib/import/movieRemoval.ts, POST /api/import/movies/remove): it
 * deletes exactly the movie logs, their private notes, the movie items in the
 * account's own "watched_movies" / "movie_watchlist" lists and then those
 * lists once empty, and nothing else (decoys: TV logs and notes, a TV shelf
 * item, movie items in a custom list, a TV list and another account's list,
 * a non-movie item in a movie list, another app's collections); a second run
 * removes nothing; a tight write budget stops it part way with what remains
 * and when to retry, and the next run finishes; it is refused during an
 * import; every delete reaches the write observer (the appview's
 * write-through). Also: a TV-only import writes no movie record and creates
 * no movie list, and removal after an earlier movie import leaves the TV import
 * intact.
 *
 * No network, no accounts: the PDS is a fake agent (Bluesky-style
 * ratelimit-* headers, applyWrites in both the repo and a space) and TMDB a
 * stub fetch. Run: node scripts/movie-removal-check.ts (Node >= 22.18).
 * Exits non-zero on any failure.
 */
import type { Agent } from "@atproto/api";
import {
  REMOVAL_DURING_IMPORT,
  REMOVAL_RUNNING,
  claimMovieRemoval,
  isRemovingMovies,
  releaseMovieRemoval,
  removeMovieRecords,
  selectMovieRecords,
  readMovieSnapshot,
  countSelection,
} from "../src/lib/import/movieRemoval.ts";
import { PUBLIC_REPO, type WriteDestination } from "../src/lib/atproto/write.ts";
import { setWriteListener, type WriteEvent } from "../src/lib/atproto/writeObserver.ts";
import { HOUR_MS, isRateLimitedError, resetBudgets } from "../src/lib/atproto/writeBudget.ts";
import { upstreamErrorBody } from "../src/lib/apiErrors.ts";
import { formatSpaceUri } from "../src/lib/atproto/space-uri.ts";
import { parseExport } from "../src/lib/import/parse.ts";
import type { Source } from "../src/lib/import/source.ts";
import { computePlan, executeImport } from "../src/lib/import/importer.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const DID = "did:plc:movies";
const OTHER = "did:plc:someoneelse";
const SPACE = formatSpaceUri({ authority: DID, type: "at.stim.tv.diary", skey: "diary" });
const LOG = "at.stim.tv.log";
const NOTE = "at.stim.tv.note";
const LIST = "social.popfeed.feed.list";
const ITEM = "social.popfeed.feed.listItem";

// --- stub TMDB (for the import scenario) ---------------------------------------

process.env.TMDB_API_KEY = "stub";
globalThis.fetch = (async (input: unknown) => {
  const url = new URL(String(input));
  const id = Number(url.pathname.split("/").pop());
  return new Response(
    JSON.stringify({ id, name: `Show ${id}`, title: `Movie ${id}`, number_of_episodes: 2, genres: [] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}) as typeof fetch;

// --- fake PDS --------------------------------------------------------------------

class FakePds {
  // `${space ?? ""}|${collection}` -> rkey -> value
  records = new Map<string, Map<string, Record<string, unknown>>>();
  // Points the hourly window has left (ratelimit-remaining).
  hourLeft: number;
  applyWritesCalls = 0;
  seq = 0;
  agent: Agent;

  constructor(hourLeft = 5000) {
    this.hourLeft = hourLeft;
    const self = this;
    const uri = (space: string | undefined, c: string, rkey: string) =>
      space ? `${space}/${c}/${rkey}` : `at://${DID}/${c}/${rkey}`;
    const headers = () => ({
      "ratelimit-limit": "5000",
      "ratelimit-remaining": String(Math.max(0, self.hourLeft)),
      "ratelimit-reset": String(Math.floor((Date.now() + HOUR_MS) / 1000)),
      "ratelimit-policy": "5000;w=3600",
    });
    const ns = (kind: "repo" | "space") => ({
      async listRecords(p: { space?: string; collection: string; limit?: number; cursor?: string }) {
        const all = [...self.coll(p.space, p.collection).entries()].sort(([a], [b]) => (a < b ? -1 : 1));
        const from = p.cursor ? all.findIndex(([k]) => k > (p.cursor as string)) : 0;
        const limit = p.limit ?? 50;
        const page = from < 0 ? [] : all.slice(from, from + limit);
        const cursor = page.length === limit ? page[page.length - 1][0] : undefined;
        return {
          data: {
            records: page.map(([rkey, value]) =>
              kind === "space"
                ? { collection: p.collection, rkey, cid: "c", value }
                : { uri: uri(undefined, p.collection, rkey), cid: "c", value },
            ),
            cursor,
          },
        };
      },
      async createRecord(p: { space?: string; collection: string; rkey?: string; record: Record<string, unknown> }) {
        const rkey = p.rkey ?? self.nextRkey();
        self.spend(3);
        self.coll(p.space, p.collection).set(rkey, p.record);
        return { data: { uri: uri(p.space, p.collection, rkey), cid: `cid${self.seq}` }, headers: headers() };
      },
      async putRecord(p: { space?: string; collection: string; rkey: string; record: Record<string, unknown> }) {
        self.spend(2);
        self.coll(p.space, p.collection).set(p.rkey, p.record);
        return { data: { uri: uri(p.space, p.collection, p.rkey), cid: `cid${++self.seq}` }, headers: headers() };
      },
      async applyWrites(p: {
        space?: string;
        writes: Array<{ $type: string; collection: string; rkey?: string; value?: Record<string, unknown> }>;
      }) {
        self.applyWritesCalls++;
        if (p.writes.length > 200) throw Object.assign(new Error("too many writes"), { status: 400 });
        const cost = p.writes.reduce((n, w) => n + (w.$type.endsWith("#delete") ? 1 : 3), 0);
        self.spend(cost);
        const results = p.writes.map((w) => {
          const rkey = w.rkey ?? self.nextRkey();
          if (w.$type.endsWith("#delete")) {
            const c = self.coll(p.space, w.collection);
            // As the PDS does: deleting a record that isn't there fails the batch.
            if (!c.has(rkey)) throw Object.assign(new Error("Could not find record"), { status: 400 });
            c.delete(rkey);
            return { $type: `${w.$type.split("#")[0]}#deleteResult` };
          }
          self.coll(p.space, w.collection).set(rkey, w.value ?? {});
          return { uri: uri(p.space, w.collection, rkey), cid: `cid${self.seq}` };
        });
        return { data: { results }, headers: headers() };
      },
    });
    this.agent = {
      pdsUrl: new URL("https://lionsmane.us-east.host.bsky.network"),
      com: { atproto: { repo: ns("repo"), space: ns("space") } },
    } as unknown as Agent;
  }

  nextRkey(): string {
    return `3z${String(++this.seq).padStart(8, "0")}`;
  }

  spend(points: number) {
    if (this.hourLeft < points) {
      throw Object.assign(new Error("RateLimitExceeded"), {
        status: 429,
        error: "RateLimitExceeded",
        headers: {
          "ratelimit-limit": "5000",
          "ratelimit-remaining": "0",
          "ratelimit-reset": String(Math.floor((Date.now() + HOUR_MS) / 1000)),
          "ratelimit-policy": "5000;w=3600",
        },
      });
    }
    this.hourLeft -= points;
  }

  coll(space: string | undefined, collection: string) {
    const k = `${space ?? ""}|${collection}`;
    let m = this.records.get(k);
    if (!m) this.records.set(k, (m = new Map()));
    return m;
  }

  put(space: string | undefined, collection: string, rkey: string, value: Record<string, unknown>) {
    this.coll(space, collection).set(rkey, value);
  }

  // Every record as "space|collection/rkey".
  keys(): Set<string> {
    const out = new Set<string>();
    for (const [k, m] of this.records) for (const rkey of m.keys()) out.add(`${k}/${rkey}`);
    return out;
  }
}

const listUri = (rkey: string, did = DID) => `at://${did}/${LIST}/${rkey}`;
const pub = (collection: string, rkey: string) => `|${collection}/${rkey}`;
const spc = (collection: string, rkey: string) => `${SPACE}|${collection}/${rkey}`;

/**
 * The account after the half-run movie import, plus every decoy. Returns the
 * keys removal must delete.
 */
function seed(pds: FakePds, opts: { shelf?: number } = {}): Set<string> {
  const expect = new Set<string>();
  const shelf = opts.shelf ?? 250;
  // Diary: movie logs (one with a private note) and TV logs.
  for (let i = 1; i <= 5; i++) {
    pds.put(undefined, LOG, `m${i}`, { $type: LOG, tmdbId: String(600 + i), mediaType: "movie", tags: ["trakt-import"] });
    expect.add(pub(LOG, `m${i}`));
  }
  for (let i = 1; i <= 3; i++) {
    pds.put(undefined, LOG, `t${i}`, { $type: LOG, tmdbId: "1396", mediaType: "tv", season: 1, episode: i });
  }
  // Private notes in the diary space.
  pds.put(SPACE, NOTE, "m1", { $type: NOTE, text: "movie note", mediaType: "movie" });
  expect.add(spc(NOTE, "m1"));
  pds.put(SPACE, NOTE, "t1", { $type: NOTE, text: "tv note", mediaType: "tv" });
  pds.put(SPACE, NOTE, "gone-movie", { $type: NOTE, text: "left behind", mediaType: "movie" });
  expect.add(spc(NOTE, "gone-movie"));
  pds.put(SPACE, NOTE, "gone-tv", { $type: NOTE, text: "orphan tv", mediaType: "tv" });

  // Lists.
  const lists: Record<string, string | undefined> = {
    Lwm: "watched_movies",
    Lmw: "movie_watchlist",
    Lwm2: "watched_movies", // also holds a non-movie item: stays
    Ltv: "watched_tv_shows",
    Lcw: "currently_watching_tv_shows",
    Ltw: "tv_show_watchlist",
    Lcustom: "list",
    Lnotype: undefined,
  };
  for (const [rkey, listType] of Object.entries(lists)) {
    pds.put(undefined, LIST, rkey, { $type: LIST, name: rkey, ...(listType ? { listType } : {}) });
  }
  expect.add(pub(LIST, "Lwm"));
  expect.add(pub(LIST, "Lmw"));

  const item = (rkey: string, list: string, cwt: string, extra: Record<string, unknown> = {}) =>
    pds.put(undefined, ITEM, rkey, {
      $type: ITEM,
      listUri: list,
      creativeWorkType: cwt,
      identifiers: { tmdbId: rkey },
      ...extra,
    });
  for (let i = 0; i < shelf; i++) {
    const rkey = `iwm${String(i).padStart(4, "0")}`;
    item(rkey, listUri("Lwm"), "movie", { listType: "watched_movies" });
    expect.add(pub(ITEM, rkey));
  }
  for (let i = 0; i < 3; i++) {
    item(`imw${i}`, listUri("Lmw"), "movie", { listType: "movie_watchlist" });
    expect.add(pub(ITEM, `imw${i}`));
  }
  item("iwm2movie", listUri("Lwm2"), "movie");
  expect.add(pub(ITEM, "iwm2movie"));
  // Decoys.
  item("iwm2book", listUri("Lwm2"), "book"); // a non-movie item in a movie list
  item("itv", listUri("Ltv"), "tv_show", { listType: "watched_tv_shows" }); // TV shelf item
  item("itw", listUri("Ltw"), "tv_show", { listType: "tv_show_watchlist" });
  item("icustom", listUri("Lcustom"), "movie"); // a movie in a custom list
  item("imovieintv", listUri("Lcw"), "movie"); // a movie in a TV list
  item("inotype", listUri("Lnotype"), "movie");
  item("iother", listUri("Lwm", OTHER), "movie"); // another account's movie list
  item("ihandle", `at://someone.example/${LIST}/Lwm`, "movie"); // not by DID
  item("inolist", "", "movie", { listType: "watched_movies" }); // no listUri, says watched_movies
  // Another app's collections.
  pds.put(undefined, "app.bsky.graph.list", "Lwm", { listType: "watched_movies", name: "x" });
  pds.put(undefined, "com.example.list.item", "x1", { listUri: listUri("Lwm"), creativeWorkType: "movie" });
  pds.put(undefined, "at.stim.tv.settings", "self", { diaryLocation: "repo" });
  return expect;
}

const events: WriteEvent[] = [];
setWriteListener((e) => events.push(e));

const notesRemoved: string[] = [];
const logsRemoved: string[] = [];
let listItemDrops = 0;
const hooks = {
  onLogDeleted: (rkey: string) => logsRemoved.push(rkey),
  onNoteDeleted: (rkey: string) => notesRemoved.push(rkey),
  onListItemsDeleted: () => {
    listItemDrops++;
  },
};
const publicDiary = { diary: PUBLIC_REPO as WriteDestination, notesSpace: SPACE, ...hooks };

function resetObservers() {
  events.length = 0;
  notesRemoved.length = 0;
  logsRemoved.length = 0;
  listItemDrops = 0;
}

// --- 1. selection --------------------------------------------------------------

console.log("selection: exactly the movie records, nothing else");
{
  resetBudgets();
  const pds = new FakePds();
  const expect = seed(pds);
  const snap = await readMovieSnapshot(pds.agent, DID, { diary: PUBLIC_REPO, notesSpace: SPACE });
  const counts = countSelection(selectMovieRecords(DID, snap));
  check(
    "counts: 5 logs, 251 shelf items, 3 watchlist items, 2 lists, 2 notes",
    JSON.stringify(counts) === JSON.stringify({ logs: 5, shelfItems: 251, watchlistItems: 3, lists: 2, notes: 2 }),
    counts,
  );
  const noNotes = await readMovieSnapshot(pds.agent, DID, { diary: PUBLIC_REPO, notesSpace: null });
  check("no notes space: notes not read", noNotes.notes === null && countSelection(selectMovieRecords(DID, noNotes)).notes === 0);
  check("expected set has 263 records", expect.size === 5 + 2 + 251 + 3 + 2, expect.size);
}

// --- 2. removal ----------------------------------------------------------------

console.log("removal: deletes exactly that set; the indexes hear every delete");
{
  resetBudgets();
  resetObservers();
  const pds = new FakePds();
  const expect = seed(pds);
  const before = pds.keys();
  const r = await removeMovieRecords(pds.agent, DID, publicDiary);
  const after = pds.keys();
  const gone = [...before].filter((k) => !after.has(k));
  check(
    "removed: 5 logs, 251 shelf, 3 watchlist, 2 lists, 2 notes",
    JSON.stringify(r.removed) === JSON.stringify({ logs: 5, shelfItems: 251, watchlistItems: 3, lists: 2, notes: 2 }),
    r.removed,
  );
  check(
    "remaining: all 0, not stopped",
    Object.values(r.remaining).every((n) => n === 0) && r.stopped === null,
    { remaining: r.remaining, stopped: String(r.stopped?.error) },
  );
  check(
    "exactly the expected records are gone",
    gone.length === expect.size && gone.every((k) => expect.has(k)),
    { extra: gone.filter((k) => !expect.has(k)), missed: [...expect].filter((k) => after.has(k)) },
  );
  const kept = (k: string) => after.has(k);
  check(
    "decoys kept: TV logs, TV note, orphan TV note",
    kept(pub(LOG, "t1")) && kept(pub(LOG, "t2")) && kept(pub(LOG, "t3")) && kept(spc(NOTE, "t1")) && kept(spc(NOTE, "gone-tv")),
  );
  check(
    "decoys kept: TV shelf + watchlist items, movies in custom/TV/untyped lists, other account's, by-handle, no-list",
    ["itv", "itw", "icustom", "imovieintv", "inotype", "iother", "ihandle", "inolist", "iwm2book"].every((k) => kept(pub(ITEM, k))),
  );
  check(
    "lists kept: the movie list with a book in it, and every non-movie list",
    ["Lwm2", "Ltv", "Lcw", "Ltw", "Lcustom", "Lnotype"].every((k) => kept(pub(LIST, k))),
  );
  check(
    "other apps' collections untouched",
    kept("|app.bsky.graph.list/Lwm") && kept("|com.example.list.item/x1") && kept("|at.stim.tv.settings/self"),
  );
  check("batches of at most 200 (251 shelf items -> 2 batches)", pds.applyWritesCalls === 1 + 1 + 2 + 1 + 1, pds.applyWritesCalls);
  const deletes = events.filter((e) => e.op === "delete");
  const deleted = new Set(
    deletes.map((e) => (e.op === "delete" ? `${e.dest.kind === "space" ? e.dest.spaceUri : ""}|${e.collection}/${e.rkey}` : "")),
  );
  check(
    "write observer: one delete event per removed record, right destination",
    deletes.length === expect.size && [...expect].every((k) => deleted.has(k)) && events.every((e) => e.op === "delete"),
    { events: deletes.length },
  );
  check("in-memory hooks: logs and notes", logsRemoved.length === 5 && notesRemoved.sort().join() === "gone-movie,m1", { logsRemoved, notesRemoved });
  check("listItem cache dropped", listItemDrops > 0);

  console.log("removal: a second run removes nothing");
  resetObservers();
  const calls = pds.applyWritesCalls;
  const again = await removeMovieRecords(pds.agent, DID, publicDiary);
  check(
    "removed all 0, remaining all 0",
    Object.values(again.removed).every((n) => n === 0) && Object.values(again.remaining).every((n) => n === 0) && again.stopped === null,
    again,
  );
  check("no writes", pds.applyWritesCalls === calls && events.length === 0);
  check("records unchanged", JSON.stringify([...pds.keys()].sort()) === JSON.stringify([...after].sort()));
}

// --- 3. tight write budget ------------------------------------------------------

console.log("removal: a tight write budget stops part way, the next run finishes");
{
  resetBudgets();
  resetObservers();
  // 1,130 points left this hour: the first (probe) batch is 30 deletes, then
  // the headers say 1,100 left, and the bulk reserve keeps 1,000 of them.
  const pds = new FakePds(1130);
  const expect = seed(pds);
  const r = await removeMovieRecords(pds.agent, DID, publicDiary);
  const removedTotal = Object.values(r.removed).reduce((a, b) => a + b, 0);
  const remainingTotal = Object.values(r.remaining).reduce((a, b) => a + b, 0);
  check("stopped on the budget", r.stopped !== null && isRateLimitedError(r.stopped.error), String(r.stopped?.error));
  check("removed 130 (30 probe + 100 to the reserve)", removedTotal === 130, r.removed);
  check("removed + remaining = everything", removedTotal + remainingTotal === expect.size, { removed: r.removed, remaining: r.remaining });
  check("the reserve is untouched", pds.hourLeft === 1000, pds.hourLeft);
  check("logs first, then notes", r.removed.logs === 5 && r.removed.notes === 2 && r.remaining.lists === 2);
  const body = upstreamErrorBody(r.stopped?.error);
  check(
    "answered as a 429 with a retry time",
    body.status === 429 && typeof body.body.retryAfter === "number" && body.body.retryAfter > 0 && /limiting writes/.test(body.body.error),
    body,
  );
  check("nothing outside the set touched", [...expect].length - remainingTotal === removedTotal && pds.keys().has(pub(LOG, "t1")));

  // The window turns over.
  pds.hourLeft = 5000;
  resetBudgets();
  const r2 = await removeMovieRecords(pds.agent, DID, publicDiary);
  check(
    "the next run removes the rest, lists last",
    r2.stopped === null &&
      r2.removed.logs === 0 &&
      r2.removed.shelfItems + r2.removed.watchlistItems === r.remaining.shelfItems + r.remaining.watchlistItems &&
      r2.removed.lists === 2 &&
      Object.values(r2.remaining).every((n) => n === 0),
    r2,
  );
  check("every expected record gone, no other", [...expect].every((k) => !pds.keys().has(k)) && pds.keys().has(pub(ITEM, "icustom")));
}

console.log("removal: a refusal from the server mid-way");
{
  resetBudgets();
  // The server knows of writes this process doesn't (another app spent the
  // hour): it refuses the batch the allowance thought would fit.
  const pds = new FakePds(5000);
  seed(pds, { shelf: 10 });
  const realSpend = pds.spend.bind(pds);
  let n = 0;
  pds.spend = (points: number) => {
    if (++n === 2) pds.hourLeft = 0;
    realSpend(points);
  };
  const r = await removeMovieRecords(pds.agent, DID, publicDiary);
  check("stopped, rate-limited, logs removed, the rest remaining", r.stopped !== null && isRateLimitedError(r.stopped.error) && r.removed.logs === 5 && r.remaining.shelfItems === 11, r);
}

// --- 4. lists only when empty ----------------------------------------------------

console.log("removal: a movie list gets an item meanwhile -> kept");
{
  resetBudgets();
  const pds = new FakePds();
  seed(pds, { shelf: 3 });
  // Something adds a TV item to the movie watchlist while removal runs (after
  // the first read, before the lists go).
  const orig = (pds.agent as unknown as { com: { atproto: { repo: { applyWrites: (p: unknown) => Promise<unknown> } } } }).com.atproto.repo;
  const apply = orig.applyWrites;
  let added = false;
  orig.applyWrites = async (p: unknown) => {
    const res = await apply(p);
    if (!added) {
      added = true;
      pds.put(undefined, ITEM, "zlate", { listUri: listUri("Lmw"), creativeWorkType: "tv_show" });
    }
    return res;
  };
  const r = await removeMovieRecords(pds.agent, DID, publicDiary);
  check("Lmw kept, Lwm removed", pds.keys().has(pub(LIST, "Lmw")) && !pds.keys().has(pub(LIST, "Lwm")) && r.removed.lists === 1, r);
  check("reported as done (the kept list is no longer one to remove)", r.stopped === null && r.remaining.lists === 0, r.remaining);
}

// --- 5. whole diary in a space ----------------------------------------------------

console.log("removal: a whole diary in a space");
{
  resetBudgets();
  resetObservers();
  const pds = new FakePds();
  pds.put(SPACE, LOG, "sm1", { mediaType: "movie", tmdbId: "603" });
  pds.put(SPACE, LOG, "st1", { mediaType: "tv", tmdbId: "1396", season: 1, episode: 1 });
  pds.put(undefined, LOG, "stray", { mediaType: "movie", tmdbId: "603" }); // not the diary
  const r = await removeMovieRecords(pds.agent, DID, {
    diary: { kind: "space", spaceUri: SPACE },
    notesSpace: null,
    ...hooks,
  });
  check(
    "the space's movie log goes; its TV log and the public repo stay",
    r.removed.logs === 1 && !pds.keys().has(spc(LOG, "sm1")) && pds.keys().has(spc(LOG, "st1")) && pds.keys().has(pub(LOG, "stray")),
    r,
  );
  check(
    "observer told the space delete",
    events.some((e) => e.op === "delete" && e.dest.kind === "space" && e.rkey === "sm1"),
  );
}

// --- 6. one at a time; never during an import ------------------------------------

console.log("guards: refused during an import, one removal at a time");
{
  check("refused while an import runs", claimMovieRemoval(DID, true) === REMOVAL_DURING_IMPORT && !isRemovingMovies(DID));
  check("claimed", claimMovieRemoval(DID, false) === null && isRemovingMovies(DID));
  check("a second one refused", claimMovieRemoval(DID, false) === REMOVAL_RUNNING);
  releaseMovieRemoval(DID);
  check("released", !isRemovingMovies(DID) && claimMovieRemoval(DID, false) === null);
  releaseMovieRemoval(DID);
}

// --- 7. imports: TV only writes no movies; removal after an old movie import keeps TV ---

console.log("import: TV only writes no movie record; removal after an earlier movie import keeps the TV import");
{
  const history = [
    { watched_at: "2025-01-05T20:00:00.000Z", type: "episode", episode: { ids: { tmdb: 1 }, season: 1, number: 1 }, show: { ids: { tmdb: 1396 }, title: "Breaking Bad" } },
    { watched_at: "2025-01-06T20:00:00.000Z", type: "episode", episode: { ids: { tmdb: 2 }, season: 1, number: 2 }, show: { ids: { tmdb: 1396 }, title: "Breaking Bad" } },
    { watched_at: "2025-01-02T20:00:00.000Z", type: "movie", movie: { ids: { tmdb: 603 }, title: "The Matrix" } },
    { watched_at: "2025-02-02T20:00:00.000Z", type: "movie", movie: { ids: { tmdb: 550 }, title: "Fight Club" } },
  ];
  const watchlist = [
    { type: "movie", movie: { ids: { tmdb: 680 }, title: "Pulp Fiction" }, listed_at: "2024-01-01T00:00:00.000Z" },
    { type: "show", show: { ids: { tmdb: 1399 }, title: "Game of Thrones" }, listed_at: "2024-01-03T00:00:00.000Z" },
  ];
  const source: Source = {
    listEntries: () => ["watched-history-1.json", "lists-watchlist.json"],
    read: (name) => JSON.stringify(name === "lists-watchlist.json" ? watchlist : history),
  };
  const run = async (pds: FakePds) => {
    const parsed = parseExport(source, source.listEntries());
    const plan = await computePlan(pds.agent, DID, parsed);
    return executeImport(pds.agent, DID, plan, { pace: { batchPauseMs: 0 } });
  };
  const types = (pds: FakePds) => [...pds.coll(undefined, LIST).values()].map((l) => l.listType).sort();

  resetBudgets();
  const tv = new FakePds();
  const res = await run(tv);
  check("TV only: 2 plays written", res.watchesWritten === 2 && res.failures === 0, res);
  check("TV only: no movie log", [...tv.coll(undefined, LOG).values()].every((v) => v.mediaType === "tv"));
  check("TV only: no movie listItem", [...tv.coll(undefined, ITEM).values()].every((v) => v.creativeWorkType !== "movie"));
  check("TV only: no movie list created", !types(tv).includes("watched_movies") && !types(tv).includes("movie_watchlist"), types(tv));

  // What an import from before tvlog went TV only left in an account (the
  // --movies option is gone): 2 movie logs, 2 movie shelf items, 1 movie
  // watchlist item and the two movie lists. Then today's import on top.
  resetBudgets();
  const both = new FakePds();
  both.put(undefined, LIST, "Lwm", { $type: LIST, name: "Watched Movies", listType: "watched_movies" });
  both.put(undefined, LIST, "Lmw", { $type: LIST, name: "Movie Watchlist", listType: "movie_watchlist" });
  for (const [rkey, id, list, listType] of [
    ["om603", "603", "Lwm", "watched_movies"],
    ["om550", "550", "Lwm", "watched_movies"],
    ["om680", "680", "Lmw", "movie_watchlist"],
  ] as const) {
    both.put(undefined, ITEM, rkey, { $type: ITEM, creativeWorkType: "movie", identifiers: { tmdbId: id }, listType, listUri: listUri(list) });
  }
  both.put(undefined, LOG, "ol603", { $type: LOG, tmdbId: "603", mediaType: "movie", watchedAt: "2025-01-02T20:00:00.000Z", tags: ["trakt-import"] });
  both.put(undefined, LOG, "ol550", { $type: LOG, tmdbId: "550", mediaType: "movie", watchedAt: "2025-02-02T20:00:00.000Z", tags: ["trakt-import"] });
  const imported = await run(both);
  check("the TV import over it writes its 2 plays", imported.watchesWritten === 2 && imported.failures === 0, imported);
  check("the earlier movie lists are still there", types(both).includes("watched_movies") && types(both).includes("movie_watchlist"), types(both));
  const tvBefore = [...both.keys()].filter((k) => {
    const [coll, rkey] = k.split("|")[1].split("/");
    const v = both.coll(undefined, coll).get(rkey);
    return v && v.mediaType !== "movie" && v.creativeWorkType !== "movie" && v.listType !== "watched_movies" && v.listType !== "movie_watchlist";
  });
  const r = await removeMovieRecords(both.agent, DID, { diary: PUBLIC_REPO, notesSpace: null });
  check(
    "removal takes the 2 movie logs, 2 shelf items, 1 watchlist item, 2 lists",
    JSON.stringify(r.removed) === JSON.stringify({ logs: 2, shelfItems: 2, watchlistItems: 1, lists: 2, notes: 0 }),
    r.removed,
  );
  check("the TV import is intact", tvBefore.length > 0 && tvBefore.every((k) => both.keys().has(k)), tvBefore);
  // Re-uploading TV only afterwards: nothing to write.
  const again = await computePlan(both.agent, DID, parseExport(source, source.listEntries()));
  check("a TV-only re-upload afterwards skips everything", again.counts.watchesToWrite === 0 && again.counts.watchesSkipped === 2, again.counts);
}

setWriteListener(undefined);
console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
