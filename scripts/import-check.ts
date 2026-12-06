/**
 * Offline checks for the Trakt import's handling of plays without a usable
 * date (src/lib/import/{parse,records,importer}.ts): what counts as undated,
 * that such a play becomes a log with no watchedAt field, and that the
 * idempotency keys never duplicate an undated play on a re-import; and that
 * the import is TV only unless asked (movies leave the plan, are counted in
 * moviesSkipped, and TV plays keep their keys). No network,
 * no accounts: the export is an in-memory Source and the repo a fake agent
 * that only answers listRecords. Run: node scripts/import-check.ts
 * (Node >= 22.18, native type-stripping). Exits non-zero on any failure.
 */
import type { Agent } from "@atproto/api";
import { normalizeEvent, parseExport, traktWatchedAt } from "../src/lib/import/parse.ts";
import type { Source } from "../src/lib/import/source.ts";
import { buildWatchValue, watchKey, watchKeys, WATCH_COLLECTION } from "../src/lib/import/records.ts";
import { computePlan, planListTypes, planPoints } from "../src/lib/import/importer.ts";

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

console.log("normalizeEvent / buildWatchValue");
const undatedEp = normalizeEvent(ep("1970-01-01T00:00:00.000Z"));
check("epoch play -> event with watchedAt \"\"", undatedEp?.watchedAt === "" && undatedEp.season === 1, undatedEp);
const value = buildWatchValue(undatedEp!, false, { uri: "at://x", cid: "c" });
check("undated log written without the field", !("watchedAt" in value) && value.createdAt !== undefined, value);
const datedValue = buildWatchValue(normalizeEvent(ep("2025-01-05T20:00:00.000Z"))!, false, { uri: "at://x", cid: "c" });
check("dated log keeps it", datedValue.watchedAt === "2025-01-05T20:00:00.000Z");
check("missing watched_at -> undated", normalizeEvent(movie(undefined) as never)?.watchedAt === "");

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
const parsed = parseExport(source, source.listEntries(), { movies: true });
check("every play kept (none skipped for its date)", parsed.events.length === 5 && parsed.skippedNoTmdb === 0, parsed.events.length);
check("undated sort first", parsed.events.slice(0, 4).every((e) => e.watchedAt === "") && parsed.events[4].watchedAt !== "");
const flagOf = (season: number, episode: number, dated: boolean) =>
  parsed.rewatchFlags[parsed.events.findIndex((e) => e.season === season && e.episode === episode && Boolean(e.watchedAt) === dated)];
check("the dated play of an undated-first episode is the rewatch", flagOf(1, 1, true) === true && flagOf(1, 1, false) === false);
check("--since leaves undated plays out", parseExport(source, source.listEntries(), { since: "2024-01-01", movies: true }).events.length === 1);

// A fake repo: listRecords returns `diary` for the log collection, nothing else.
function fakeAgent(diary: Record<string, unknown>[]): Agent {
  return {
    com: {
      atproto: {
        repo: {
          listRecords: async (p: { collection: string }) => ({
            data: {
              records: (p.collection === WATCH_COLLECTION ? diary : []).map((value, i) => ({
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
check("first import writes all 5", fresh.counts.watchesToWrite === 5, fresh.counts);

// What that import would have written, now in the repo: a re-import writes nothing.
const written = parsed.events.map((e, i) => buildWatchValue(e, parsed.rewatchFlags[i], { uri: "", cid: "" }));
const again = await computePlan(fakeAgent(written), "did:plc:check", parsed);
check("re-import writes nothing", again.counts.watchesToWrite === 0 && again.counts.watchesSkipped === 5, again.counts);

// Only one of the two undated 1x2 plays made it (say, a crash): the re-run
// writes exactly the missing one.
const partial = written.filter((v, i) => !(i === parsed.events.findIndex((e) => e.episode === 2)));
const resumed = await computePlan(fakeAgent(partial), "did:plc:check", parsed);
check("resume writes only the missing undated play", resumed.counts.watchesToWrite === 1, resumed.counts);

console.log("TV only by default: movies leave the plan");
{
  const mixedHistory = [
    ep("2025-01-05T20:00:00.000Z", 1),
    ep("2025-01-06T20:00:00.000Z", 2),
    ep("1970-01-01T00:00:00.000Z", 3), // undated TV play
    ep("2025-01-07T20:00:00.000Z", 1), // a TV rewatch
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
  const mixed: Source = {
    listEntries: () => ["watched-history-1.json", "lists-watchlist.json"],
    read: (name) => JSON.stringify(name === "lists-watchlist.json" ? watchlist : mixedHistory),
  };
  const tv = parseExport(mixed, mixed.listEntries());
  check("default parse: no movie plays", tv.events.length === 4 && tv.events.every((e) => e.mediaType === "tv"), tv.events.length);
  check("default parse: no movie works", tv.works.length === 1 && tv.works[0].mediaType === "tv", tv.works.map((w) => w.key));
  check("default parse: no movie watchlist entries", tv.watchlistEntries.length === 1 && tv.watchlistEntries[0].mediaType === "tv");
  check(
    "moviesSkipped: 4 plays of 2 movies, 2 watchlist",
    JSON.stringify(tv.moviesSkipped) === JSON.stringify({ plays: 4, titles: 2, watchlist: 2 }) && !tv.includesMovies,
    tv.moviesSkipped,
  );
  const tvPlan = await computePlan(fakeAgent([]), "did:plc:check", tv);
  const c = tvPlan.counts;
  check(
    "TV-only counts: 4 plays, 1 title (1 show, 0 movies), 1 watchlist",
    c.events === 4 && c.works === 1 && c.shows === 1 && c.movies === 0 && c.watchesToWrite === 4 && c.watchlistToCreate === 1 && c.watchlistMovies === 0,
    c,
  );
  check("TV-only counts carry moviesSkipped", !c.moviesIncluded && c.moviesSkipped.plays === 4 && c.moviesSkipped.titles === 2 && c.moviesSkipped.watchlist === 2, c);
  const tvLists = [...planListTypes(tvPlan)].sort();
  check(
    "TV-only plan writes into no movie list",
    JSON.stringify(tvLists) === JSON.stringify(["currently_watching_tv_shows", "tv_show_watchlist", "watched_tv_shows"]),
    tvLists,
  );
  check("TV-only estimate: 4 plays + 1 show + 1 watchlist + 3 lists", planPoints(tvPlan) === (4 + 1 + 1 + 3) * 3, planPoints(tvPlan));

  const all = parseExport(mixed, mixed.listEntries(), { movies: true });
  const allPlan = await computePlan(fakeAgent([]), "did:plc:check", all);
  const a = allPlan.counts;
  check(
    "with movies: the old behaviour (8 plays, 3 titles, 3 watchlist)",
    a.events === 8 && a.works === 3 && a.shows === 1 && a.movies === 2 && a.watchlistToCreate === 3 && a.watchlistMovies === 2 && a.moviesIncluded,
    a,
  );
  check("with movies: nothing reported skipped", JSON.stringify(a.moviesSkipped) === JSON.stringify({ plays: 0, titles: 0, watchlist: 0 }));
  check("with movies: all 5 lists", planListTypes(allPlan).size === 5);

  // TV plays keep their idempotency keys (and rewatch flags) with movies left out.
  const tvKeysOf = (p: typeof tv) =>
    watchKeys(p.events.map((e, i) => buildWatchValue(e, p.rewatchFlags[i], { uri: "", cid: "" })))
      .filter((_, i) => p.events[i].mediaType === "tv");
  check("TV keys identical with and without movies", JSON.stringify(tvKeysOf(tv)) === JSON.stringify(tvKeysOf(all)), [tvKeysOf(tv), tvKeysOf(all)]);
  const tvFlags = (p: typeof tv) => p.rewatchFlags.filter((_, i) => p.events[i].mediaType === "tv");
  check("TV rewatch flags identical", JSON.stringify(tvFlags(tv)) === JSON.stringify(tvFlags(all)));

  // A mixed import stopped part way (the movie plays and two TV plays in the
  // repo): the TV-only re-upload writes the two missing TV plays, nothing else.
  const writtenAll = all.events.map((e, i) => buildWatchValue(e, all.rewatchFlags[i], { uri: "", cid: "" }));
  const partialMixed = writtenAll.filter((v, i) => all.events[i].mediaType === "movie" || i < 3);
  const tvPresent = partialMixed.filter((v) => v.mediaType === "tv").length;
  const reup = await computePlan(fakeAgent(partialMixed), "did:plc:check", tv);
  check(
    "re-upload after a mixed partial import skips what exists",
    reup.counts.watchesToWrite === 4 - tvPresent && reup.counts.watchesSkipped === tvPresent && tvPresent > 0,
    { tvPresent, counts: reup.counts },
  );
}

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
