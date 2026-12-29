/**
 * Offline checks for the Trakt import's handling of plays without a usable
 * date (src/lib/import/{parse,records,importer}.ts): what counts as undated,
 * that such a play becomes a log with no watchedAt field, and that the
 * idempotency keys never duplicate an undated play on a re-import; and that
 * the import is TV only, unconditionally (movies leave the plan, are counted
 * in moviesSkipped, TV plays keep their keys, and movie records already in
 * the account are never matched or rewritten); and that a show already on the
 * account's watchlist stays there when the export has plays of it (it gains
 * watchedEpisodes, is never moved). No network,
 * no accounts: the export is an in-memory Source and the repo a fake agent
 * that only answers listRecords. Run: node scripts/import-check.ts
 * (Node >= 22.18, native type-stripping). Exits non-zero on any failure.
 */
import type { Agent } from "@atproto/api";
import { normalizeEvent, parseExport, traktWatchedAt, type PlayEvent } from "../src/lib/import/parse.ts";
import type { Source } from "../src/lib/import/source.ts";
import { buildWatchValue, targetListType, watchKey, watchKeys, LIST_ITEM_COLLECTION, WATCH_COLLECTION } from "../src/lib/import/records.ts";
import type { WorkGroup } from "../src/lib/import/parse.ts";
import type { WorkDetail } from "../src/lib/import/tmdb.ts";
import { computePlan, executeImport, planListTypes, planPoints } from "../src/lib/import/importer.ts";
import { resetBudgets } from "../src/lib/atproto/writeBudget.ts";
import { refreshPopfeedSnapshot } from "../src/lib/sources/read.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

console.log("traktWatchedAt: what counts as undated");
check("real instant kept byte-for-byte", traktWatchedAt("2025-01-05T20:00:00.000Z") === "2025-01-05T20:00:00.000Z");
check("absent / null / empty", traktWatchedAt(undefined) === "" && traktWatchedAt(null) === "" && traktWatchedAt("") === "");
check("unparseable", traktWatchedAt("unknown") === "" && traktWatchedAt("released") === "");
check("Unix epoch placeholder", traktWatchedAt("1970-01-01T00:00:00.000Z") === "" && traktWatchedAt("1970-01-01T00:00:01Z") === "");
check("year 0/1 placeholders", traktWatchedAt("0001-01-01T00:00:00Z") === "" && traktWatchedAt("0000-12-31T00:00:00Z") === "");
check("1971 onwards is real", traktWatchedAt("1971-01-01T00:00:00.000Z") === "1971-01-01T00:00:00.000Z");
check("non-string", traktWatchedAt(5) === "");

const ep = (watched_at: string | null | undefined, number = 1, extra: Record<string, unknown> = {}) => ({
  ...(watched_at === undefined ? {} : { watched_at }),
  action: "watch",
  type: "episode" as const,
  episode: { ids: { tmdb: 62085 }, season: 1, number },
  show: { ids: { tmdb: 1396 }, title: "Breaking Bad" },
  ...extra,
});
const movie = (watched_at: string | null | undefined) => ({
  ...(watched_at === undefined ? {} : { watched_at }),
  type: "movie" as const,
  movie: { ids: { tmdb: 603 }, title: "The Matrix" },
});

// normalizeEvent's TV play, or null (a movie, or no tmdb id).
function tvEvent(e: unknown): PlayEvent | null {
  const n = normalizeEvent(e as never);
  return n && !("movie" in n) ? n : null;
}

console.log("normalizeEvent / buildWatchValue");
const undatedEp = tvEvent(ep("1970-01-01T00:00:00.000Z"));
check("epoch play -> event with watchedAt \"\"", undatedEp?.watchedAt === "" && undatedEp.season === 1, undatedEp);
const value = buildWatchValue(undatedEp!, false, { uri: "at://x", cid: "c" });
check("undated log written without the field", !("watchedAt" in value) && value.createdAt !== undefined, value);
const datedValue = buildWatchValue(tvEvent(ep("2025-01-05T20:00:00.000Z"))!, false, { uri: "at://x", cid: "c" });
check("dated log keeps it", datedValue.watchedAt === "2025-01-05T20:00:00.000Z");
check("written as mediaType tv", datedValue.mediaType === "tv" && value.mediaType === "tv", datedValue);
check("missing watched_at -> undated", tvEvent(ep(undefined))?.watchedAt === "");
const moviePlay = normalizeEvent(movie("2025-01-05T20:00:00.000Z") as never);
check("a movie play is only counted, never a play event", moviePlay !== null && "movie" in moviePlay && moviePlay.movie === 603, moviePlay);

console.log("watchKeys: stable keys for undated plays");
const k = watchKeys([
  { tmdbId: "603" },
  { tmdbId: "603", watchedAt: "2025-01-01T00:00:00Z" },
  { tmdbId: "603" },
  { tmdbId: "1396", season: 1, episode: 1 },
  { tmdbId: "603", watchedAt: "" },
]);
check(
  "undated numbered per thing, dated plain",
  JSON.stringify(k) ===
    JSON.stringify(["603|||#1", "603|2025-01-01T00:00:00Z||", "603|||#2", "1396||1|1#1", "603|||#3"]),
  k,
);
check("watchKey unchanged for dated", watchKey({ tmdbId: "603", watchedAt: "2025-01-01T00:00:00Z" }) === "603|2025-01-01T00:00:00Z||");
check(
  "an epoch-stamped record counts as the undated play",
  watchKeys([{ tmdbId: "603", watchedAt: "1970-01-01T00:00:00.000Z" }])[0] === "603|||#1",
);

console.log("parseExport + computePlan: re-imports never duplicate undated plays");
const history = [
  ep("2025-01-05T20:00:00.000Z", 1), // dated: a rewatch (the undated 1x1 is earlier)
  ep("1970-01-01T00:00:00.000Z", 1), // undated 1x1
  ep(null, 2), // undated 1x2
  ep("1970-01-01T00:00:00.000Z", 2), // a second undated 1x2
  movie("1970-01-01T00:00:00.000Z"),
];
const source: Source = {
  listEntries: () => ["watched-history-1.json"],
  read: () => JSON.stringify(history),
};
const parsed = parseExport(source, source.listEntries());
check(
  "every TV play kept (none skipped for its date); the movie counted",
  parsed.events.length === 4 && parsed.skippedNoTmdb === 0 && parsed.moviesSkipped.plays === 1,
  parsed.events.length,
);
check("undated sort first", parsed.events.slice(0, 3).every((e) => e.watchedAt === "") && parsed.events[3].watchedAt !== "");
const flagOf = (season: number, episode: number, dated: boolean) =>
  parsed.rewatchFlags[parsed.events.findIndex((e) => e.season === season && e.episode === episode && Boolean(e.watchedAt) === dated)];
check("the dated play of an undated-first episode is the rewatch", flagOf(1, 1, true) === true && flagOf(1, 1, false) === false);
{
  const since = parseExport(source, source.listEntries(), { since: "2024-01-01" });
  check("--since leaves undated plays out (movie plays too)", since.events.length === 1 && since.moviesSkipped.plays === 0, since.moviesSkipped);
}

// A fake repo: listRecords returns `diary` for the log collection, `items`
// for listItems, nothing else.
function fakeAgent(diary: Record<string, unknown>[], items: Record<string, unknown>[] = []): Agent {
  return {
    com: {
      atproto: {
        repo: {
          listRecords: async (p: { collection: string }) => ({
            data: {
              records: (p.collection === WATCH_COLLECTION ? diary : p.collection === LIST_ITEM_COLLECTION ? items : []).map((value, i) => ({
                uri: `at://did:plc:check/${p.collection}/3k${i}`,
                cid: `c${i}`,
                value,
              })),
            },
          }),
        },
      },
    },
  } as unknown as Agent;
}

const fresh = await computePlan(fakeAgent([]), "did:plc:check", parsed);
check("first import writes all 4", fresh.counts.watchesToWrite === 4, fresh.counts);

// What that import would have written, now in the repo: a re-import writes nothing.
const written = parsed.events.map((e, i) => buildWatchValue(e, parsed.rewatchFlags[i], { uri: "", cid: "" }));
const again = await computePlan(fakeAgent(written), "did:plc:check", parsed);
check("re-import writes nothing", again.counts.watchesToWrite === 0 && again.counts.watchesSkipped === 4, again.counts);

// Only one of the two undated 1x2 plays made it (say, a crash): the re-run
// writes exactly the missing one.
const partial = written.filter((v, i) => !(i === parsed.events.findIndex((e) => e.episode === 2)));
const resumed = await computePlan(fakeAgent(partial), "did:plc:check", parsed);
check("resume writes only the missing undated play", resumed.counts.watchesToWrite === 1, resumed.counts);

console.log("TV only: movies leave the plan, always");
{
  const tvHistory = [
    ep("2025-01-05T20:00:00.000Z", 1),
    ep("2025-01-06T20:00:00.000Z", 2),
    ep("1970-01-01T00:00:00.000Z", 3), // undated TV play
    ep("2025-01-07T20:00:00.000Z", 1), // a TV rewatch
  ];
  const mixedHistory = [
    ...tvHistory,
    movie("2025-01-02T20:00:00.000Z"),
    movie("2025-03-02T20:00:00.000Z"), // a movie rewatch
    { watched_at: "2025-02-01T00:00:00.000Z", type: "movie", movie: { ids: { tmdb: 550 }, title: "Fight Club" } },
    movie(null), // an undated movie play
  ];
  const watchlist = [
    { type: "movie", movie: { ids: { tmdb: 680 }, title: "Pulp Fiction" }, listed_at: "2024-01-01T00:00:00.000Z" },
    { type: "movie", movie: { ids: { tmdb: 13 }, title: "Forrest Gump" }, listed_at: "2024-01-02T00:00:00.000Z" },
    { type: "show", show: { ids: { tmdb: 1399 }, title: "Game of Thrones" }, listed_at: "2024-01-03T00:00:00.000Z" },
  ];
  const exportOf = (hist: unknown[]): Source => ({
    listEntries: () => ["watched-history-1.json", "lists-watchlist.json"],
    read: (name) => JSON.stringify(name === "lists-watchlist.json" ? watchlist : hist),
  });
  const mixed = exportOf(mixedHistory);
  const tv = parseExport(mixed, mixed.listEntries());
  check("no movie plays", tv.events.length === 4 && tv.events.every((e) => e.workTmdbId === 1396), tv.events.length);
  check("no movie works", tv.works.length === 1 && tv.works[0].key === "tv:1396", tv.works.map((w) => w.key));
  check("no movie watchlist entries", tv.watchlistEntries.length === 1 && tv.watchlistEntries[0].tmdbId === 1399);
  check(
    "moviesSkipped: 4 plays of 2 movies, 2 watchlist, none on lists",
    JSON.stringify(tv.moviesSkipped) === JSON.stringify({ plays: 4, titles: 2, watchlist: 2, lists: 0 }),
    tv.moviesSkipped,
  );
  const tvPlan = await computePlan(fakeAgent([]), "did:plc:check", tv);
  const c = tvPlan.counts;
  check(
    "counts: 4 plays, 1 show, 1 watchlist",
    c.events === 4 && c.shows === 1 && c.watchesToWrite === 4 && c.watchlistToCreate === 1,
    c,
  );
  check("counts carry moviesSkipped", c.moviesSkipped.plays === 4 && c.moviesSkipped.titles === 2 && c.moviesSkipped.watchlist === 2, c);
  const tvLists = [...planListTypes(tvPlan)].sort();
  check(
    "the plan writes into no movie list",
    JSON.stringify(tvLists) === JSON.stringify(["currently_watching_tv_shows", "tv_show_watchlist", "watched_tv_shows"]),
    tvLists,
  );
  // The three shelf lists are not the import's to write: the account's
  // one-time copy (src/lib/atproto/listCopy.ts) writes them before it runs.
  check("estimate: 4 plays + 1 show + 1 watchlist (shelves come with the copy)", planPoints(tvPlan) === (4 + 1 + 1) * 3, planPoints(tvPlan));

  // TV plays keep their idempotency keys (and rewatch flags) whether or not
  // the export had movies in it.
  const tvSrc = exportOf(tvHistory);
  const plain = parseExport(tvSrc, tvSrc.listEntries());
  const keysOf = (p: typeof tv) =>
    watchKeys(p.events.map((e, i) => buildWatchValue(e, p.rewatchFlags[i], { uri: "", cid: "" })));
  check("TV keys identical with and without movies in the export", JSON.stringify(keysOf(tv)) === JSON.stringify(keysOf(plain)), [keysOf(tv), keysOf(plain)]);
  check("TV rewatch flags identical", JSON.stringify(tv.rewatchFlags) === JSON.stringify(plain.rewatchFlags));

  // An account an earlier import filled with movie logs and two TV plays: the
  // re-upload writes the two missing TV plays, nothing else; the movie logs
  // neither count as present plays nor get written again.
  const writtenTv = tv.events.map((e, i) => buildWatchValue(e, tv.rewatchFlags[i], { uri: "", cid: "" }));
  const movieLogs = [
    { tmdbId: "603", mediaType: "movie", watchedAt: "2025-01-02T20:00:00.000Z", tags: ["trakt-import"] },
    { tmdbId: "550", mediaType: "movie", watchedAt: "2025-02-01T00:00:00.000Z", tags: ["trakt-import"] },
    // A movie log whose key would equal an undated TV play of show 1396
    // without an episode: never mistaken for it.
    { tmdbId: "1396", mediaType: "movie", tags: ["trakt-import"] },
  ];
  const reup = await computePlan(fakeAgent([...movieLogs, ...writtenTv.slice(0, 2)]), "did:plc:check", tv);
  check(
    "re-upload over an earlier movie import writes only the missing TV plays",
    reup.counts.watchesToWrite === 2 && reup.counts.watchesSkipped === 2,
    reup.counts,
  );

  // A movie listItem whose TMDB id equals the show's: the show gets its own
  // item; the movie item is never matched (or rewritten).
  const movieItem = {
    creativeWorkType: "movie",
    identifiers: { tmdbId: "1396" },
    listType: "watched_movies",
    listUri: "at://did:plc:check/social.popfeed.feed.list/movies",
    title: "Some film",
  };
  const withMovieItem = await computePlan(fakeAgent([], [movieItem]), "did:plc:check", tv);
  check(
    "a movie item with the show's id is not the show's item",
    withMovieItem.counts.listItemsToCreate === 1 && withMovieItem.counts.listItemsToUpdate === 0 && withMovieItem.itemByTmdb.size === 0,
    withMovieItem.counts,
  );
}

console.log("a watchlisted show stays on the watchlist (an account still on Popfeed records: the import copies first)");
{
  // A small in-memory PDS for executeImport: listRecords, createRecord,
  // putRecord and applyWrites over collection -> rkey -> value.
  const DID = "did:plc:watchlist";
  const LIST = "at.stim.tv.list";
  const ITEM = LIST_ITEM_COLLECTION;
  const PF_LIST = "social.popfeed.feed.list";
  const PF_ITEM = "social.popfeed.feed.listItem";
  const headers = {
    "ratelimit-limit": "5000",
    "ratelimit-remaining": "4000",
    "ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
    "ratelimit-policy": "5000;w=3600",
  };
  class Pds {
    data = new Map<string, Map<string, Record<string, unknown>>>();
    puts: string[] = [];
    seq = 0;
    coll(c: string) {
      let m = this.data.get(c);
      if (!m) this.data.set(c, (m = new Map()));
      return m;
    }
    uri(c: string, rkey: string) {
      return `at://${DID}/${c}/${rkey}`;
    }
    get agent(): Agent {
      const self = this;
      return {
        pdsUrl: new URL("https://pds.example"),
        com: {
          atproto: {
            repo: {
              listRecords: async (p: { collection: string }) => ({
                data: {
                  records: [...self.coll(p.collection).entries()]
                    .sort(([a], [b]) => (a < b ? 1 : -1))
                    .map(([rkey, value]) => ({ uri: self.uri(p.collection, rkey), cid: "c", value })),
                },
              }),
              createRecord: async (p: { collection: string; rkey?: string; record: Record<string, unknown> }) => {
                const rkey = p.rkey ?? `3n${String(++self.seq).padStart(6, "0")}`;
                self.coll(p.collection).set(rkey, p.record);
                return { data: { uri: self.uri(p.collection, rkey), cid: `c${self.seq}` }, headers };
              },
              putRecord: async (p: { collection: string; rkey: string; record: Record<string, unknown> }) => {
                self.puts.push(`${p.collection}/${p.rkey}`);
                self.coll(p.collection).set(p.rkey, p.record);
                return { data: { uri: self.uri(p.collection, p.rkey), cid: `c${++self.seq}` }, headers };
              },
              applyWrites: async (p: { writes: { collection: string; rkey?: string; value?: Record<string, unknown> }[] }) => {
                const results = p.writes.map((w) => {
                  const rkey = w.rkey ?? `3w${String(++self.seq).padStart(6, "0")}`;
                  self.coll(w.collection).set(rkey, w.value ?? {});
                  return { uri: self.uri(w.collection, rkey), cid: "c" };
                });
                return { data: { results }, headers };
              },
            },
          },
        },
      } as unknown as Agent;
    }
  }

  // Season 1 of The Hunting Wives (tmdb 241609, say) seen; the show already
  // on the TV watchlist for season 2. Plus another show, on no list.
  const show = (n: number, id = 241609, title = "The Hunting Wives") => ({
    watched_at: `2025-07-${String(10 + n).padStart(2, "0")}T20:00:00.000Z`,
    type: "episode" as const,
    episode: { ids: { tmdb: 9000 + n }, season: 1, number: n },
    show: { ids: { tmdb: id }, title },
  });
  const hist = [show(1), show(2), show(3), show(1, 1396, "Breaking Bad")];
  const src: Source = { listEntries: () => ["watched-history-1.json"], read: () => JSON.stringify(hist) };
  const parsedWl = parseExport(src, src.listEntries());

  const pds = new Pds();
  // The account as tvlog left it before the move: Popfeed records.
  pds.coll(PF_LIST).set("Ltw", { $type: PF_LIST, listType: "tv_show_watchlist", name: "TV Watchlist", createdAt: "2026-08-01T00:00:00.000Z" });
  const watchlisted = {
    $type: PF_ITEM,
    creativeWorkType: "tv_show",
    identifiers: { tmdbId: "241609" },
    listType: "tv_show_watchlist",
    listUri: `at://${DID}/${PF_LIST}/Ltw`,
    title: "The Hunting Wives",
    addedAt: "2026-11-01T00:00:00.000Z",
  };
  pds.coll(PF_ITEM).set("3hw", { ...watchlisted });
  const popfeedSnapshot = () => JSON.stringify([...pds.coll(PF_LIST).entries(), ...pds.coll(PF_ITEM).entries()]);
  const popfeedBefore = popfeedSnapshot();
  const HW = "241609"; // the show's shelf item key
  const ownWatchlist = `at://${DID}/${LIST}/tv_show_watchlist`;

  resetBudgets();
  // The account's Popfeed snapshot, as a request's background refresh stores it.
  await refreshPopfeedSnapshot(pds.agent, DID);
  const plan = await computePlan(pds.agent, DID, parsedWl);
  check("plan (from what the copy will write): one update (the watchlisted show), one create", plan.counts.listItemsToUpdate === 1 && plan.counts.listItemsToCreate === 1, plan.counts);
  check("planning wrote nothing", pds.coll(ITEM).size === 0 && pds.coll(LIST).size === 0);
  const res = await executeImport(pds.agent, DID, plan, { pace: { batchPauseMs: 0 } });
  check("import ran clean", res.failures === 0 && res.watchesWritten === 4, res);
  const hw = pds.coll(ITEM).get(HW)!;
  check(
    "the watchlisted show is still on the watchlist (its copied item, the watchlist shelf)",
    hw?.listType === "tv_show_watchlist" && hw.listUri === ownWatchlist,
    hw && { listType: hw.listType, listUri: hw.listUri },
  );
  check("no Popfeed record was changed or added", popfeedSnapshot() === popfeedBefore);
  const eps = (v: Record<string, unknown>) =>
    ((v.watchedEpisodes as { seasonNumber: number; episodeNumber: number }[] | undefined) ?? [])
      .map((e) => `${e.seasonNumber}x${e.episodeNumber}`)
      .sort()
      .join();
  check("it gained the watched episodes", eps(hw) === "1x1,1x2,1x3", eps(hw));
  check("its addedAt kept", hw.addedAt === watchlisted.addedAt, hw.addedAt);
  const items = [...pds.coll(ITEM).values()];
  check("no second item for it", items.filter((v) => (v.identifiers as { tmdbId: string }).tmdbId === "241609").length === 1);
  const bb = items.find((v) => (v.identifiers as { tmdbId: string }).tmdbId === "1396");
  check(
    "a show on no list behaves as before: a new Currently Watching item",
    bb?.listType === "currently_watching_tv_shows" && eps(bb) === "1x1",
    bb && { listType: bb.listType },
  );
  const lists = [...pds.coll(LIST).entries()].map(([k, l]) => `${k}=${l.listType}`).sort();
  check(
    "the three shelves (from the copy), at their fixed keys, and no other list",
    JSON.stringify(lists) === JSON.stringify(["currently_watching_tv_shows=currently_watching_tv_shows", "tv_show_watchlist=tv_show_watchlist", "watched_tv_shows=watched_tv_shows"]),
    lists,
  );
  check("Breaking Bad's item at its key", pds.coll(ITEM).has("1396"));
  const subjects = [...pds.coll(WATCH_COLLECTION).values()].map((v) => (v.subject as { uri: string }).uri);
  check("the logs point at the new items", subjects.every((u) => u.startsWith(`at://${DID}/${ITEM}/`)), subjects);

  // Re-upload: nothing new, nothing rewritten, still on the watchlist.
  const putsBefore = pds.puts.length;
  const logsBefore = pds.coll(WATCH_COLLECTION).size;
  const plan2 = await computePlan(pds.agent, DID, parsedWl);
  check("re-upload plans nothing", plan2.counts.watchesToWrite === 0 && plan2.counts.listItemsToUpdate === 0 && plan2.counts.listItemsToCreate === 0, plan2.counts);
  const res2 = await executeImport(pds.agent, DID, plan2, { pace: { batchPauseMs: 0 } });
  check(
    "re-upload is idempotent (no write, still on the watchlist)",
    res2.watchesWritten === 0 && pds.puts.length === putsBefore && pds.coll(WATCH_COLLECTION).size === logsBefore &&
      pds.coll(ITEM).get(HW)!.listType === "tv_show_watchlist",
    { puts: pds.puts.length - putsBefore, res2 },
  );

  // A later export with season 2 plays too: still the watchlist, more episodes.
  const later = [...hist, { ...show(1), watched_at: "2026-12-01T20:00:00.000Z", episode: { ids: { tmdb: 9101 }, season: 2, number: 1 } }];
  const srcLater: Source = { listEntries: () => ["watched-history-1.json"], read: () => JSON.stringify(later) };
  resetBudgets();
  await executeImport(pds.agent, DID, await computePlan(pds.agent, DID, parseExport(srcLater, srcLater.listEntries())), { pace: { batchPauseMs: 0 } });
  const hw2 = pds.coll(ITEM).get(HW)!;
  check("a later import merges more episodes, still on the watchlist", hw2.listType === "tv_show_watchlist" && eps(hw2) === "1x1,1x2,1x3,2x1", eps(hw2));
}

console.log("targetListType: specials never make up TMDB's regular-episode count");
{
  const group = (keys: [number, number][]): WorkGroup => ({
    key: "tv:1",
    tmdbId: 1,
    title: "Show",
    episodes: new Map(keys.map(([s, e]) => [`${s}-${e}`, { seasonNumber: s, episodeNumber: e }])),
  });
  // number_of_episodes: regular seasons only.
  const detail = { numberOfEpisodes: 3 } as WorkDetail;
  check("2 of 3 regular + 2 specials -> currently watching", targetListType(group([[1, 1], [1, 2], [0, 1], [0, 2]]), detail) === "currently_watching_tv_shows");
  check("specials only -> currently watching", targetListType(group([[0, 1], [0, 2], [0, 3]]), detail) === "currently_watching_tv_shows");
  check("all 3 regular -> watched", targetListType(group([[1, 1], [1, 2], [2, 1]]), detail) === "watched_tv_shows");
  check("all 3 regular + a special -> watched", targetListType(group([[1, 1], [1, 2], [2, 1], [0, 1]]), detail) === "watched_tv_shows");
  check("no TMDB count -> currently watching", targetListType(group([[1, 1]]), null) === "currently_watching_tv_shows");
}

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
