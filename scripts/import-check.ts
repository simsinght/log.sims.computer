/**
 * Offline checks for the Trakt import's handling of plays without a usable
 * date (src/lib/import/{parse,records,importer}.ts): what counts as undated,
 * that such a play becomes a log with no watchedAt field, and that the
 * idempotency keys never duplicate an undated play on a re-import. No network,
 * no accounts: the export is an in-memory Source and the repo a fake agent
 * that only answers listRecords. Run: node scripts/import-check.ts
 * (Node >= 22.18, native type-stripping). Exits non-zero on any failure.
 */
import type { Agent } from "@atproto/api";
import { normalizeEvent, parseExport, traktWatchedAt } from "../src/lib/import/parse.ts";
import type { Source } from "../src/lib/import/source.ts";
import { buildWatchValue, watchKey, watchKeys, WATCH_COLLECTION } from "../src/lib/import/records.ts";
import { computePlan } from "../src/lib/import/importer.ts";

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
const parsed = parseExport(source, source.listEntries());
check("every play kept (none skipped for its date)", parsed.events.length === 5 && parsed.skippedNoTmdb === 0, parsed.events.length);
check("undated sort first", parsed.events.slice(0, 4).every((e) => e.watchedAt === "") && parsed.events[4].watchedAt !== "");
const flagOf = (season: number, episode: number, dated: boolean) =>
  parsed.rewatchFlags[parsed.events.findIndex((e) => e.season === season && e.episode === episode && Boolean(e.watchedAt) === dated)];
check("the dated play of an undated-first episode is the rewatch", flagOf(1, 1, true) === true && flagOf(1, 1, false) === false);
check("--since leaves undated plays out", parseExport(source, source.listEntries(), { since: "2024-01-01" }).events.length === 1);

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

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
