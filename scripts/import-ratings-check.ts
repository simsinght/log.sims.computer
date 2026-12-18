/**
 * Offline checks for the Trakt import's ratings (src/lib/import/{parse,
 * importer,storedExport}.ts, records: src/lib/ratings.ts):
 *
 *  - the parser: show and season ratings kept (the subject is the SHOW's
 *    TMDB id plus the season number, never the season's own TMDB id);
 *    episode and movie ratings, entries without a show TMDB id and ratings
 *    outside 1-10 left out and counted; a subject rated twice keeps the
 *    latest; the files found in a zip's folder too;
 *  - the plan: a create only for subjects with no record at their key, the
 *    counts, the budget points;
 *  - the writes: applyWrites creates at <tmdbId> / <tmdbId>-s<n> with the
 *    rating and title; a second run creates nothing; an existing rating
 *    (changed in tvlog) is never overwritten; an account that already
 *    imported its history gets only the missing ratings and no duplicate
 *    log; scope "ratings" writes nothing else (and reads no list, looks
 *    nothing up); a session without the rating grant skips the ratings and
 *    finishes the rest;
 *  - the stored export carries the ratings, and one stored before (none)
 *    still loads.
 *
 * No network, no accounts: the export is an in-memory Source and the PDS an
 * in-memory fake. Run: node scripts/import-ratings-check.ts (Node >= 22.18).
 */
import fs from "node:fs";
import type { Agent } from "@atproto/api";
import { parseExport, parseRatings } from "../src/lib/import/parse.ts";
import type { Source } from "../src/lib/import/source.ts";
import { WATCH_COLLECTION, LIST_ITEM_COLLECTION, watchKeys } from "../src/lib/import/records.ts";
import { computePlan, executeImport, planPoints } from "../src/lib/import/importer.ts";
import { fromStoredExport, toStoredExport } from "../src/lib/import/storedExport.ts";
import { RATING_COLLECTION, toRating } from "../src/lib/ratings.ts";
import { resetBudgets } from "../src/lib/atproto/writeBudget.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

// TMDB is never reached: display fields are optional for the import.
// Counted, so a check can say an import made no lookup at all.
let fetches = 0;
globalThis.fetch = (async () => {
  fetches++;
  throw new Error("offline");
}) as typeof fetch;

// --- the fixture: a Trakt export with every kind of rating -----------------
const BB = { title: "Breaking Bad", year: 2008, ids: { trakt: 1, slug: "breaking-bad", tvdb: 81189, imdb: "tt0903747", tmdb: 1396 } };
const GOT = { title: "Game of Thrones", year: 2011, ids: { trakt: 1390, slug: "game-of-thrones", tvdb: 121361, imdb: "tt0944947", tmdb: 1399 } };
const SEV = { title: "Severance", year: 2022, ids: { trakt: 2, slug: "severance", tmdb: 95396 } };
const ratingsShows = [
  { rated_at: "2023-01-05T20:11:00.000Z", rating: 9, type: "show", show: BB },
  { rated_at: "2022-03-01T10:00:00.000Z", rating: 6, type: "show", show: GOT },
  // The same show again, later: this one stands.
  { rated_at: "2024-06-01T10:00:00.000Z", rating: 7, type: "show", show: GOT },
  // No TMDB id: left out.
  { rated_at: "2023-01-01T00:00:00.000Z", rating: 8, type: "show", show: { title: "Obscure", ids: { trakt: 99, slug: "obscure" } } },
  // Outside 1-10, and not an integer: left out.
  { rated_at: "2023-01-01T00:00:00.000Z", rating: 11, type: "show", show: SEV },
  { rated_at: "2023-01-01T00:00:00.000Z", rating: 7.5, type: "show", show: SEV },
];
const ratingsSeasons = [
  // season.ids.tmdb is TMDB's SEASON id (3572): never the subject.
  { rated_at: "2023-01-05T20:11:00.000Z", rating: 8, type: "season", season: { number: 2, ids: { trakt: 3, tvdb: 30272, tmdb: 3573 } }, show: BB },
  { rated_at: "2023-02-05T20:11:00.000Z", rating: 10, type: "season", season: { number: 5, ids: { trakt: 6, tmdb: 3578 } }, show: BB },
  // Specials (season 0).
  { rated_at: "2023-02-05T20:11:00.000Z", rating: 4, type: "season", season: { number: 0, ids: { tmdb: 3571 } }, show: GOT },
  // An earlier rating of BB season 2: the later one (8) stands.
  { rated_at: "2021-01-01T00:00:00.000Z", rating: 3, type: "season", season: { number: 2, ids: { tmdb: 3573 } }, show: BB },
  // No show TMDB id.
  { rated_at: "2023-01-01T00:00:00.000Z", rating: 5, type: "season", season: { number: 1, ids: { tmdb: 1 } }, show: { title: "x", ids: { trakt: 5 } } },
];
const ratingsEpisodes = [
  { rated_at: "2023-01-05T20:11:00.000Z", rating: 10, type: "episode", episode: { season: 5, number: 14, title: "Ozymandias", ids: { tmdb: 62161 } }, show: BB },
  { rated_at: "2023-01-05T20:11:00.000Z", rating: 9, type: "episode", episode: { season: 3, number: 9, ids: { tmdb: 63141 } }, show: GOT },
];
const ratingsMovies = [
  { rated_at: "2023-01-05T20:11:00.000Z", rating: 8, type: "movie", movie: { title: "The Matrix", year: 1999, ids: { tmdb: 603 } } },
];
const history = [
  { watched_at: "2025-01-05T20:00:00.000Z", type: "episode", episode: { ids: { tmdb: 62085 }, season: 1, number: 1 }, show: BB },
  { watched_at: "2025-01-06T20:00:00.000Z", type: "episode", episode: { ids: { tmdb: 62086 }, season: 1, number: 2 }, show: BB },
  { watched_at: "2025-02-06T20:00:00.000Z", type: "episode", episode: { ids: { tmdb: 63056 }, season: 1, number: 1 }, show: GOT },
];
// As a zip unpacks: everything under one folder.
const files: Record<string, unknown> = {
  "export/watched-history-1.json": history,
  "export/ratings-shows.json": ratingsShows,
  "export/ratings-seasons.json": ratingsSeasons,
  "export/ratings-episodes.json": ratingsEpisodes,
  "export/ratings-movies.json": ratingsMovies,
};
const sourceOf = (f: Record<string, unknown>): Source => ({
  listEntries: () => Object.keys(f),
  read: (name) => JSON.stringify(f[name]),
});
const source = sourceOf(files);

console.log("parser");
const { ratings, skipped } = parseRatings(source, source.listEntries());
const byKey = new Map(ratings.map((r) => [r.season === null ? `${r.tmdbId}` : `${r.tmdbId}-s${r.season}`, r]));
check("two shows and three seasons kept", ratings.length === 5 && ratings.filter((r) => r.season === null).length === 2, ratings);
check("a show rating: show TMDB id, rating, title", JSON.stringify(byKey.get("1396")) === JSON.stringify({ tmdbId: 1396, season: null, rating: 9, title: "Breaking Bad" }), byKey.get("1396"));
check("a season rating: the SHOW's TMDB id + the season number", byKey.get("1396-s5")?.rating === 10 && byKey.get("1396-s5")?.tmdbId === 1396, byKey.get("1396-s5"));
check("no subject from a season's own TMDB id", ratings.every((r) => r.tmdbId === 1396 || r.tmdbId === 1399), ratings.map((r) => r.tmdbId));
check("specials (season 0) kept", byKey.get("1399-s0")?.rating === 4);
check("a duplicate keeps the latest rated_at (show)", byKey.get("1399")?.rating === 7, byKey.get("1399"));
check("a duplicate keeps the latest rated_at (season, earlier one after it)", byKey.get("1396-s2")?.rating === 8, byKey.get("1396-s2"));
check(
  "left out, counted: 2 episodes, 1 movie, 2 without a TMDB id, 2 not 1-10",
  JSON.stringify(skipped) === JSON.stringify({ episodes: 2, movies: 1, noTmdb: 2, invalid: 2 }),
  skipped,
);
{
  const loose = sourceOf({ "ratings-shows.json": ratingsShows, "watched-history-1.json": history });
  check("loose files (no folder) are found too", parseRatings(loose, loose.listEntries()).ratings.length === 2);
  const none = sourceOf({ "watched-history-1.json": history });
  const p = parseExport(none, none.listEntries());
  check("an export without ratings parses to none", p.ratings?.length === 0 && p.ratingsSkipped?.episodes === 0);
  const broken: Source = { listEntries: () => ["ratings-shows.json", "watched-history-1.json"], read: (n) => (n === "ratings-shows.json" ? "{oops" : JSON.stringify(history)) };
  check("an unreadable ratings file is skipped, the rest imports", parseExport(broken, broken.listEntries()).events.length === 3);
}
const parsed = parseExport(source, source.listEntries());
check("parseExport carries them", parsed.ratings?.length === 5 && parsed.ratingsSkipped?.movies === 1);

console.log("stored export");
{
  const back = fromStoredExport(JSON.parse(JSON.stringify(toStoredExport(parsed))))!;
  check("the ratings round-trip", JSON.stringify(back.ratings) === JSON.stringify(parsed.ratings) && JSON.stringify(back.ratingsSkipped) === JSON.stringify(parsed.ratingsSkipped));
  const old = JSON.parse(JSON.stringify(toStoredExport(parsed)));
  delete old.ratings;
  delete old.ratingsSkipped;
  const oldBack = fromStoredExport(old);
  check("a job stored before ratings (no field) still loads, with none", oldBack !== null && oldBack.ratings?.length === 0 && oldBack.events.length === 3);
  const tampered = { ...JSON.parse(JSON.stringify(toStoredExport(parsed))), ratings: [{ tmdbId: 1, season: null, rating: 99, title: "" }, "x"] };
  check("an unusable stored rating is dropped", fromStoredExport(tampered)?.ratings?.length === 0);
}

// --- an in-memory PDS -------------------------------------------------------
const headers = {
  "ratelimit-limit": "5000",
  "ratelimit-remaining": "4000",
  "ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
  "ratelimit-policy": "5000;w=3600",
};
// Lists, listItems and logs, but not ratings: an OAuth token from before.
const SCOPE_WITHOUT_RATINGS = "atproto repo:at.stim.tv.list repo:at.stim.tv.listItem repo:at.stim.tv.log";
class Pds {
  did: string;
  scope: string | undefined;
  constructor(did: string, scope?: string) {
    this.did = did;
    this.scope = scope;
  }
  data = new Map<string, Map<string, Record<string, unknown>>>();
  seq = 0;
  // Every write, as "collection/rkey" (puts too).
  writes: string[] = [];
  reads: string[] = [];
  // A fault for the nth ratings batch.
  ratingFault: ((n: number) => "fail" | "land-then-fail" | null) | null = null;
  ratingBatches = 0;
  coll(c: string) {
    let m = this.data.get(c);
    if (!m) this.data.set(c, (m = new Map()));
    return m;
  }
  uri(c: string, rkey: string) {
    return `at://${this.did}/${c}/${rkey}`;
  }
  get agent(): Agent {
    const self = this;
    return {
      did: self.did,
      pdsUrl: new URL("https://pds.example"),
      ...(self.scope ? { sessionManager: { getTokenInfo: async () => ({ scope: self.scope }) } } : {}),
      com: {
        atproto: {
          repo: {
            listRecords: async (p: { collection: string }) => {
              self.reads.push(p.collection);
              return {
                data: {
                  records: [...self.coll(p.collection).entries()].map(([rkey, value]) => ({ uri: self.uri(p.collection, rkey), cid: "c", value })),
                },
              };
            },
            createRecord: async (p: { collection: string; rkey?: string; record: Record<string, unknown> }) => {
              const rkey = p.rkey ?? `3n${String(++self.seq).padStart(6, "0")}`;
              if (self.coll(p.collection).has(rkey)) throw Object.assign(new Error("record already exists"), { status: 400, error: "InvalidRequest" });
              self.coll(p.collection).set(rkey, p.record);
              self.writes.push(`${p.collection}/${rkey}`);
              return { data: { uri: self.uri(p.collection, rkey), cid: `c${self.seq}` }, headers };
            },
            putRecord: async (p: { collection: string; rkey: string; record: Record<string, unknown> }) => {
              self.coll(p.collection).set(p.rkey, p.record);
              self.writes.push(`${p.collection}/${p.rkey}`);
              return { data: { uri: self.uri(p.collection, p.rkey), cid: `c${++self.seq}` }, headers };
            },
            applyWrites: async (p: { writes: { collection: string; rkey?: string; value?: Record<string, unknown> }[] }) => {
              const rating = p.writes.some((w) => w.collection === RATING_COLLECTION);
              if (rating) self.ratingBatches++;
              const fault = rating ? (self.ratingFault?.(self.ratingBatches) ?? null) : null;
              if (fault === "fail") throw Object.assign(new Error("fetch failed"), { name: "TypeError" });
              // Atomic, as a PDS commit: a create at a taken key fails all.
              for (const w of p.writes) {
                if (w.rkey && self.coll(w.collection).has(w.rkey)) throw Object.assign(new Error("record already exists"), { status: 400, error: "InvalidRequest" });
              }
              const results = p.writes.map((w) => {
                const rkey = w.rkey ?? `3w${String(++self.seq).padStart(6, "0")}`;
                self.coll(w.collection).set(rkey, w.value ?? {});
                self.writes.push(`${w.collection}/${rkey}`);
                return { uri: self.uri(w.collection, rkey), cid: "c" };
              });
              if (fault === "land-then-fail") throw Object.assign(new Error("Upstream timed out"), { status: 504 });
              return { data: { results }, headers };
            },
          },
        },
      },
    } as unknown as Agent;
  }
}
const ratingKeys = (pds: Pds) => [...pds.coll(RATING_COLLECTION).keys()].sort();
const EXPECTED_KEYS = ["1396", "1396-s2", "1396-s5", "1399", "1399-s0"];
const logs = (pds: Pds) => [...pds.coll(WATCH_COLLECTION).values()];
const run = async (pds: Pds, scope: "all" | "lists" | "ratings" = "all") => {
  resetBudgets();
  const plan = await computePlan(pds.agent, pds.did, parsed);
  const result = await executeImport(pds.agent, pds.did, plan, { scope, pace: { batchPauseMs: 0 } });
  return { plan, result };
};

console.log("plan and write");
{
  const pds = new Pds("did:plc:zzratings1");
  resetBudgets();
  const plan = await computePlan(pds.agent, pds.did, parsed);
  const r = plan.counts.ratings;
  check(
    "counts: 2 shows, 3 seasons, 5 to create, none existing; left out counted",
    r.shows === 2 && r.seasons === 3 && r.toCreate === 5 && r.showsToCreate === 2 && r.seasonsToCreate === 3 &&
      r.existing === 0 && r.needSignIn === 0 && r.episodesSkipped === 2 && r.moviesSkipped === 1 && r.noTmdb === 2 && r.invalid === 2,
    r,
  );
  check("planning wrote nothing", pds.writes.length === 0);
  check("the estimate counts 3 points a rating", planPoints(plan, "ratings") === 15 && planPoints(plan) - planPoints({ ...plan, counts: { ...plan.counts, ratings: { ...r, toCreate: 0 } } }) === 15);
  check("scope lists costs no rating", planPoints(plan, "lists") === 0);
  const result = await executeImport(pds.agent, pds.did, plan, { pace: { batchPauseMs: 0 } });
  check("import ran clean", result.failures === 0 && result.ratingsWritten === 5 && result.watchesWritten === 3, result);
  check("ratings at their keys", JSON.stringify(ratingKeys(pds)) === JSON.stringify(EXPECTED_KEYS), ratingKeys(pds));
  const s5 = pds.coll(RATING_COLLECTION).get("1396-s5")!;
  check(
    "a season record: show tmdbId, season, rating, title, no finish date or review",
    s5.$type === RATING_COLLECTION && s5.tmdbId === "1396" && s5.season === 5 && s5.rating === 10 && s5.title === "Breaking Bad" &&
      !("finishedAt" in s5) && !("review" in s5) && typeof s5.createdAt === "string",
    s5,
  );
  const show = pds.coll(RATING_COLLECTION).get("1399")!;
  check("a show record: no season field, the latest rating", !("season" in show) && show.rating === 7, show);
  check("every record reads back as a rating", [...pds.coll(RATING_COLLECTION).entries()].every(([k, v]) => toRating(k, v) !== null));
  check("written in one applyWrites batch", pds.ratingBatches === 1, pds.ratingBatches);

  console.log("a second run creates nothing");
  const writes = pds.writes.length;
  const again = await run(pds);
  check("plans no rating", again.plan.counts.ratings.toCreate === 0 && again.plan.counts.ratings.existing === 5, again.plan.counts.ratings);
  check("writes nothing at all", pds.writes.length === writes && again.result.ratingsWritten === 0 && again.result.failures === 0, pds.writes.slice(writes));
}

console.log("an existing rating is never overwritten");
{
  const pds = new Pds("did:plc:zzratings2");
  // Rated in tvlog already: BB 3 stars (6), and a record tvlog can't read at GoT's key.
  const mine = { $type: RATING_COLLECTION, tmdbId: "1396", rating: 6, review: "mine", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z" };
  pds.coll(RATING_COLLECTION).set("1396", { ...mine });
  pds.coll(RATING_COLLECTION).set("1399", { odd: true });
  const { plan, result } = await run(pds);
  check("plan: 3 to create, 2 existing", plan.counts.ratings.toCreate === 3 && plan.counts.ratings.existing === 2 && plan.counts.ratings.showsToCreate === 0, plan.counts.ratings);
  check("only the missing ones written", result.ratingsWritten === 3 && result.failures === 0 && JSON.stringify(ratingKeys(pds)) === JSON.stringify(EXPECTED_KEYS), result);
  check("the tvlog rating is untouched", JSON.stringify(pds.coll(RATING_COLLECTION).get("1396")) === JSON.stringify(mine));
  check("no write at an existing key", !pds.writes.includes(`${RATING_COLLECTION}/1396`) && !pds.writes.includes(`${RATING_COLLECTION}/1399`));
}

console.log("an account that imported its history before ratings: only the ratings");
{
  const pds = new Pds("did:plc:zzratings3");
  // The earlier import (a build without ratings): the same export minus them.
  const earlier = { ...parsed, ratings: undefined, ratingsSkipped: undefined };
  resetBudgets();
  await executeImport(pds.agent, pds.did, await computePlan(pds.agent, pds.did, earlier), { pace: { batchPauseMs: 0 } });
  check("the history is there, no rating", logs(pds).length === 3 && pds.coll(RATING_COLLECTION).size === 0);
  const before = pds.writes.length;
  const itemsBefore = JSON.stringify([...pds.coll(LIST_ITEM_COLLECTION).entries()]);
  // A plain re-upload ("Import" / "Import ratings" in Settings: scope all).
  resetBudgets();
  const plan = await computePlan(pds.agent, pds.did, parsed);
  pds.reads = [];
  fetches = 0;
  const phases: string[] = [];
  const result = await executeImport(pds.agent, pds.did, plan, { pace: { batchPauseMs: 0 }, onProgress: (p) => phases.push(p.phase) });
  check("re-upload of an already-imported export with ratings writes only ratings: no TMDB lookup, no list or shelf read", fetches === 0 && pds.reads.length === 0, { fetches, reads: pds.reads });
  check("...and runs only the ratings phase", phases.every((p) => p === "ratings" || p === "done") && phases.includes("ratings"), phases);
  check("re-upload plans no play, no shelf write, the 5 ratings", plan.counts.watchesToWrite === 0 && plan.counts.listItemsToCreate === 0 && plan.counts.listItemsToUpdate === 0 && plan.counts.ratings.toCreate === 5, plan.counts);
  check("writes exactly the 5 ratings", pds.writes.length - before === 5 && pds.writes.slice(before).every((w) => w.startsWith(`${RATING_COLLECTION}/`)), pds.writes.slice(before));
  check("no duplicate log", logs(pds).length === 3 && new Set(watchKeys(logs(pds))).size === 3 && result.watchesWritten === 0);
  check("shelf items unchanged", JSON.stringify([...pds.coll(LIST_ITEM_COLLECTION).entries()]) === itemsBefore);
}

console.log("scope ratings: only the ratings");
{
  const pds = new Pds("did:plc:zzratings4");
  resetBudgets();
  const plan = await computePlan(pds.agent, pds.did, parsed);
  pds.reads = [];
  const progress: string[] = [];
  const result = await executeImport(pds.agent, pds.did, plan, { scope: "ratings", pace: { batchPauseMs: 0 }, onProgress: (p) => progress.push(p.phase) });
  check("only ratings written", result.ratingsWritten === 5 && pds.writes.every((w) => w.startsWith(`${RATING_COLLECTION}/`)) && pds.writes.length === 5, pds.writes);
  check("no plays, shelf items, watchlist or lists", logs(pds).length === 0 && pds.coll(LIST_ITEM_COLLECTION).size === 0 && result.watchesWritten === 0 && result.listItemsProcessed === 0);
  check("no list read, no list copy", pds.reads.length === 0, pds.reads);
  check("progress: ratings, then done", progress[0] === "ratings" && progress[progress.length - 1] === "done", progress);
  // Scope lists writes no rating.
  const pds2 = new Pds("did:plc:zzratings5");
  const r2 = await run(pds2, "lists");
  check("scope lists writes no rating", pds2.coll(RATING_COLLECTION).size === 0 && r2.result.ratingsWritten === 0);
}

console.log("a sign-in without the rating grant: ratings skipped, the rest imports");
{
  const pds = new Pds("did:plc:zzratings6", SCOPE_WITHOUT_RATINGS);
  const { plan, result } = await run(pds);
  check("plan: none to create, 5 need a sign-in", plan.counts.ratings.toCreate === 0 && plan.counts.ratings.needSignIn === 5, plan.counts.ratings);
  check("no rating written, no failure", pds.coll(RATING_COLLECTION).size === 0 && result.failures === 0 && result.ratingsNeedSignIn === 5, result);
  check("the plays still imported", result.watchesWritten === 3 && logs(pds).length === 3);
  check("no points planned for ratings", planPoints(plan, "ratings") === 0);
  // Signed in again (a token with the grant), the waiting preview plans its
  // ratings again from the export it holds: no new upload.
  const { replanRatings } = await import("../src/lib/import/importer.ts");
  const after = new Pds("did:plc:zzratings6");
  for (const [k, v] of pds.coll(WATCH_COLLECTION)) after.coll(WATCH_COLLECTION).set(k, v);
  const again = await replanRatings(after.agent, after.did, plan);
  check("replanned after a new sign-in: the 5 ratings to create, nothing else changed", again.counts.ratings.toCreate === 5 && again.counts.ratings.needSignIn === 0 && again.ratingsToCreate.length === 5 && again.counts.watchesToWrite === plan.counts.watchesToWrite && again.parsed === plan.parsed);
  const job = fs.readFileSync(new URL("../src/lib/import/job.ts", import.meta.url), "utf8");
  const status = fs.readFileSync(new URL("../src/app/api/import/status/route.ts", import.meta.url), "utf8");
  const start = fs.readFileSync(new URL("../src/app/api/import/start/route.ts", import.meta.url), "utf8");
  check("the status read and the start refresh a waiting preview's ratings", /await refreshPreparedRatings\(agent, agent\.did\)/.test(status) && /await refreshPreparedRatings\(agent, agent\.did\)/.test(start) && /needSignIn > 0/.test(job) && /sessionCanRate\(agent\)/.test(job));
  const settings = fs.readFileSync(new URL("../src/components/SettingsClient.tsx", import.meta.url), "utf8");
  check("Settings: a preview whose ratings need a sign-in offers Sign in again first, back to Settings", /needsRatingSignIn\(summary\) \?/.test(settings) && /data-import-signin/.test(settings) && /next=\$\{encodeURIComponent\("\/settings"\)\}/.test(settings) && /Import without ratings/.test(settings));
}

console.log("a lost ratings batch: the next pass writes it once");
{
  const pds = new Pds("did:plc:zzratings7");
  // Lands at the PDS, the answer never arrives.
  pds.ratingFault = (n) => (n === 1 ? "land-then-fail" : null);
  const first = await run(pds);
  check("counted as a transient failure", first.result.failedTransient === 5 && first.result.ratingsWritten === 0, first.result);
  const second = await run(pds);
  check("the next plan finds them; nothing written twice", second.plan.counts.ratings.toCreate === 0 && second.result.failures === 0 && pds.coll(RATING_COLLECTION).size === 5, second.plan.counts.ratings);
  const pds2 = new Pds("did:plc:zzratings8");
  pds2.ratingFault = (n) => (n === 1 ? "fail" : null);
  const lost = await run(pds2);
  check("a batch lost outright", lost.result.failedTransient === 5 && pds2.coll(RATING_COLLECTION).size === 0);
  const retry = await run(pds2);
  check("...is written by the next pass", retry.result.ratingsWritten === 5 && JSON.stringify(ratingKeys(pds2)) === JSON.stringify(EXPECTED_KEYS));
}

console.log("which runs need the lists grant");
{
  const { importNeedsListGrant, importWork } = await import("../src/lib/import/importer.ts");
  const none = { watchesToWrite: 0, listItemsToCreate: 0, listItemsToUpdate: 0, watchlistToCreate: 0, lists: { toCreate: 0, showsToAdd: 0 } };
  check("ratings scope: never", !importNeedsListGrant("ratings", { ...none, watchesToWrite: 9 }));
  check("a re-upload with only ratings new (scope all): no", !importNeedsListGrant("all", none) && JSON.stringify(importWork("all", none)) === '{"history":false,"lists":false}');
  check("plays, shelf or watchlist to write: yes", importNeedsListGrant("all", { ...none, watchesToWrite: 1 }) && importNeedsListGrant("all", { ...none, listItemsToUpdate: 1 }) && importNeedsListGrant("all", { ...none, watchlistToCreate: 1 }));
  check("lists to make or fill: yes (all, lists)", importNeedsListGrant("all", { ...none, lists: { toCreate: 1, showsToAdd: 0 } }) && importNeedsListGrant("lists", { ...none, lists: { toCreate: 0, showsToAdd: 2 } }));
  check("unknown counts: yes (as before)", importNeedsListGrant("all", null));
  const start = fs.readFileSync(new URL("../src/app/api/import/start/route.ts", import.meta.url), "utf8");
  const resume = fs.readFileSync(new URL("../src/lib/import/resume.ts", import.meta.url), "utf8");
  check("the start route and resume ask for the lists grant only then", /importNeedsListGrant\(scope, counts\) && !\(await sessionCanWriteLists\(agent\)\)/.test(start) && /importNeedsListGrant\(h\.scope, h\.counts\) && !\(await sessionCanWriteLists\(agent\)\)/.test(resume));
}

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
