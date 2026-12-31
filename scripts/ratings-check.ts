/**
 * Offline checks for ratings (at.stim.tv.rating; src/lib/ratings.ts):
 *  - record keys: one per subject (show / season, an episode form reserved),
 *    valid record keys, parsed back; validation of subject, stars (1-10),
 *    finished date (+ coarse precision) and review;
 *  - the record: createdAt kept on overwrite, updatedAt moves; unusable
 *    stored records (bad key, rating out of range) are not read;
 *  - the lexicon file agrees with the code (collection, key, required, fields);
 *  - the API route: PUT writes one putRecord at the derived key in the
 *    PUBLIC repo (twice = still one record), GET reads it back, DELETE one
 *    deleteRecord, bad input 400 before any write, an episode 400, a session
 *    without the grant 403 { reauth } without the global header;
 *  - the appview: write-through indexes and un-indexes a rating, Jetstream
 *    and the backfill take the collection (public repo, both routings), a
 *    backfill marks the account's ratings indexed, and the migration from
 *    production's v17 to v18 keeps everything and marks backfilled accounts,
 *    v18 to v19 (stars optional) keeps every row and takes a starless one;
 *  - stars are optional: a review or a date alone is a record without
 *    `rating`, an empty save clears, and readers that show or average stars
 *    (History's values, the people lists' stars) skip a starless record;
 *  - "Mark remaining episodes watched": the catch-up route's season scope
 *    logs exactly the season's aired, unwatched episodes at the finished date.
 * No network, no accounts. Run: node scripts/ratings-check.ts. Exits non-zero
 * on any failure.
 */
import "./app-loader.ts";
import fs from "node:fs";
import { isValidRecordKey } from "@atproto/syntax";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const R = await import("../src/lib/ratings.ts");
const { RATING_COLLECTION, ratingRkey, parseRatingRkey, parseRatingSubject, buildRatingRecord, toRating, checkFinished, checkReview } = R;

console.log("record keys and validation");
{
  for (const [subject, want] of [
    [{ tmdbId: 1396, season: null, episode: null }, "1396"],
    [{ tmdbId: 1396, season: 2, episode: null }, "1396-s2"],
    [{ tmdbId: 1396, season: 0, episode: null }, "1396-s0"],
    [{ tmdbId: 1396, season: 1, episode: 4 }, "1396-s1e4"],
  ] as const) {
    const got = ratingRkey(subject);
    check(`${want}: derived, valid, parses back`, got === want && isValidRecordKey(got) && JSON.stringify(parseRatingRkey(got)) === JSON.stringify(subject), got);
  }
  check("same grammar as favorites", (await import("../src/lib/favorites.ts")).favoriteRkey({ tmdbId: 5, season: 3, episode: null }) === ratingRkey({ tmdbId: 5, season: 3, episode: null }));
  check("an episode is refused by default", !parseRatingSubject({ tmdbId: 1, season: 1, episode: 2 }).ok);
  check("...and readable when allowed", parseRatingSubject({ tmdbId: 1, season: 1, episode: 2 }, { allowEpisode: true }).ok);
  check("a movie is refused", !parseRatingSubject({ tmdbId: 1, mediaType: "movie" }).ok);
  check("query-string digits accepted", parseRatingSubject({ tmdbId: "12", season: "0" }).ok);
  check("stars: 1..10 integers only", R.isRatingValue(1) && R.isRatingValue(10) && !R.isRatingValue(0) && !R.isRatingValue(11) && !R.isRatingValue(7.5) && !R.isRatingValue("7"));
  const now = Date.parse("2026-12-17T12:00:00Z");
  const month = checkFinished("2026-11-01T08:00:00.000Z", "month", now);
  check("finished: month precision kept", month.ok && month.value.finishedAtPrecision === "month" && month.value.finishedAt === "2026-11-01T08:00:00.000Z", month);
  check("finished: none", JSON.stringify(checkFinished(undefined, undefined, now)) === JSON.stringify({ ok: true, value: {} }));
  check("finished: precision without a date refused", !checkFinished(null, "year", now).ok);
  check("finished: unknown precision refused", !checkFinished("2026-11-01T00:00:00Z", "week", now).ok);
  check("finished: the future refused", !checkFinished("2027-06-01T00:00:00Z", undefined, now).ok);
  check("review: trimmed, empty is none", (() => { const r = checkReview("  hi \n"); return r.ok && r.value === "hi"; })() && (() => { const r = checkReview(""); return r.ok && r.value === ""; })());
  check("review: over the limit refused", !checkReview("x".repeat(R.MAX_REVIEW_GRAPHEMES + 1)).ok);
  check("review home is public (the one switch for later)", R.reviewHome() === "public");
  check("stars label", R.starsLabel(7) === "3.5" && R.starsLabel(8) === "4" && R.starsLabel(1) === "0.5");
}

console.log("the record");
{
  const s = { tmdbId: 1396, season: 2, episode: null };
  const first = buildRatingRecord(s, { rating: 7, finishedAt: "2026-11-01T08:00:00.000Z", finishedAtPrecision: "month", review: " Great ", title: "Breaking Bad" }, null, new Date("2026-12-01T00:00:00Z"));
  check("fields", JSON.stringify(first) === JSON.stringify({
    $type: RATING_COLLECTION, tmdbId: "1396", season: 2, rating: 7, finishedAt: "2026-11-01T08:00:00.000Z", finishedAtPrecision: "month",
    review: "Great", title: "Breaking Bad", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
  }), first);
  const again = buildRatingRecord(s, { rating: 9 }, first, new Date("2026-12-05T00:00:00Z"));
  check("overwrite keeps createdAt, moves updatedAt, drops what isn't sent", again.createdAt === "2026-12-01T00:00:00.000Z" && again.updatedAt === "2026-12-05T00:00:00.000Z" && !("review" in again) && !("finishedAt" in again) && again.rating === 9, again);
  const show = buildRatingRecord({ tmdbId: 7, season: null, episode: null }, { rating: 10, finishedAtPrecision: "year" });
  check("show record: no season, no precision without a date", !("season" in show) && !("finishedAtPrecision" in show));
  const read = toRating("1396-s2", first);
  check("reads back", read?.rating === 7 && read.season === 2 && read.finishedAtPrecision === "month" && read.review === "Great");
  check("key mismatch not read", toRating("1396-s3", first) === null && toRating("1396", first) === null);
  check("rating out of range not read", toRating("7", { ...show, rating: 11 }) === null && toRating("7", { ...show, rating: 0 }) === null && toRating("7", { ...show, rating: 7.5 }) === null);
  check("string season not read", toRating("1-s1", { tmdbId: "1", season: "1", rating: 5, createdAt: "x" }) === null);
  check("an episode rating (someone else's) still reads", toRating("1-s1e2", { tmdbId: "1", season: 1, episode: 2, rating: 5, createdAt: "x" })?.episode === 2);
  const noStars = buildRatingRecord(s, { review: "Loved it" }, null, new Date("2026-12-01T00:00:00Z"));
  check("no stars: the record has no rating field", !("rating" in noStars) && noStars.review === "Loved it", noStars);
  const nullStars = buildRatingRecord(s, { rating: null, finishedAt: "2026-11-01T08:00:00.000Z" });
  check("null stars: no rating field either", !("rating" in nullStars) && nullStars.finishedAt === "2026-11-01T08:00:00.000Z");
  const r2 = toRating("1396-s2", noStars);
  check("a review alone reads back, rating null", r2 !== null && r2.rating === null && r2.review === "Loved it", r2);
  check("a date alone reads back", toRating("1396-s2", nullStars)?.finishedAt === "2026-11-01T08:00:00.000Z");
  check("nothing at all (no rating, review or date) is not read", toRating("7", { tmdbId: "7", createdAt: "x" }) === null && toRating("7", { tmdbId: "7", review: "  ", createdAt: "x" }) === null);
  check("rating null is no stars, not a bad value", toRating("7", { tmdbId: "7", rating: null, review: "r", createdAt: "x" })?.rating === null);
  check("hasContent", R.ratingHasContent({ rating: 3 }) && R.ratingHasContent({ review: "r" }) && R.ratingHasContent({ finishedAt: "2026-01-01T00:00:00Z" }) && !R.ratingHasContent({ rating: null, review: " " }));
}

console.log("lexicon");
{
  const lex = JSON.parse(fs.readFileSync(new URL(`../lexicons/${RATING_COLLECTION}.json`, import.meta.url), "utf8"));
  const main = lex.defs.main;
  check("id, record, key any", lex.id === RATING_COLLECTION && main.type === "record" && main.key === "any");
  check("required tmdbId + createdAt (stars optional)", main.record.required.join() === "tmdbId,createdAt");
  const written = Object.keys(buildRatingRecord({ tmdbId: 1, season: 1, episode: 2 }, { rating: 5, finishedAt: "2026-01-01T00:00:00Z", finishedAtPrecision: "day", review: "r", title: "t" })).filter((k) => k !== "$type");
  check("exactly the fields the code can write", Object.keys(main.record.properties).sort().join() === written.sort().join(), { lex: Object.keys(main.record.properties), written });
  check("rating 1-10 integer", main.record.properties.rating.type === "integer" && main.record.properties.rating.minimum === 1 && main.record.properties.rating.maximum === 10);
  check("review limit matches the code", main.record.properties.review.maxGraphemes === R.MAX_REVIEW_GRAPHEMES);
  check("finishedAtPrecision values = watchedAtPrecision values", JSON.stringify(main.record.properties.finishedAtPrecision.knownValues) ===
    JSON.stringify(JSON.parse(fs.readFileSync(new URL("../lexicons/at.stim.tv.log.json", import.meta.url), "utf8")).defs.main.record.properties.watchedAtPrecision.knownValues));
  const app = JSON.parse(fs.readFileSync(new URL("../lexicons/at.stim.tv.authApp.json", import.meta.url), "utf8"));
  check("authApp grants at.stim.tv.rating", app.defs.main.permissions[0].collection.includes(RATING_COLLECTION));
  const { PUBLIC_REPO_COLLECTIONS } = await import("../src/lib/atproto/scopes.ts");
  check("both clients ask for it", (PUBLIC_REPO_COLLECTIONS as readonly string[]).includes(RATING_COLLECTION));
}

// --- an in-memory PDS behind a fake agent ------------------------------------
const DID = "did:plc:ratingscheck";
const repo = new Map<string, Record<string, unknown>>();
const ops: string[] = [];
let seq = 0;
const fakeAgent: Record<string, unknown> & { did: string } = {
  did: DID,
  com: {
    atproto: {
      repo: {
        getRecord: async (p: { repo: string; collection: string; rkey: string }) => {
          const v = repo.get(`${p.collection}/${p.rkey}`);
          if (!v) throw Object.assign(new Error("not found"), { status: 400, error: "RecordNotFound" });
          return { data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: "c", value: v } };
        },
        putRecord: async (p: { repo: string; collection: string; rkey: string; record: Record<string, unknown> }) => {
          ops.push(`put ${p.collection}/${p.rkey}`);
          repo.set(`${p.collection}/${p.rkey}`, p.record);
          return { data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: `c${++seq}` } };
        },
        createRecord: async (p: { repo: string; collection: string; rkey?: string; record: Record<string, unknown> }) => {
          const rkey = p.rkey ?? `tid${++seq}`;
          ops.push(`create ${p.collection}/${rkey}`);
          repo.set(`${p.collection}/${rkey}`, p.record);
          return { data: { uri: `at://${p.repo}/${p.collection}/${rkey}`, cid: `c${++seq}` } };
        },
        deleteRecord: async (p: { repo: string; collection: string; rkey: string }) => {
          ops.push(`delete ${p.collection}/${p.rkey}`);
          repo.delete(`${p.collection}/${p.rkey}`);
          return { data: {} };
        },
        applyWrites: async (p: { repo: string; writes: { $type: string; collection: string; rkey?: string; value?: Record<string, unknown> }[] }) => {
          const results = p.writes.map((w) => {
            const rkey = w.rkey ?? `tid${++seq}`;
            ops.push(`${w.$type.split("#")[1]} ${w.collection}/${rkey}`);
            if (w.$type.endsWith("#delete")) repo.delete(`${w.collection}/${rkey}`);
            else repo.set(`${w.collection}/${rkey}`, w.value!);
            return { $type: `${w.$type}Result`, uri: `at://${p.repo}/${w.collection}/${rkey}`, cid: `c${++seq}` };
          });
          return { data: { results } };
        },
        listRecords: async (p: { repo: string; collection: string }) => ({
          data: {
            records: [...repo.entries()]
              .filter(([k]) => k.startsWith(`${p.collection}/`))
              .map(([k, value]) => ({ uri: `at://${p.repo}/${k}`, cid: "c", value })),
          },
        }),
      },
      space: new Proxy({}, { get: () => async () => { ops.push("space"); throw new Error("no space writes"); } }),
    },
  },
};
(globalThis as { __tvlogFakeAgent?: unknown }).__tvlogFakeAgent = fakeAgent;

// TMDB: one show, season 1 with five episodes (the fifth not aired yet).
globalThis.fetch = (async (input: string | URL) => {
  const p = new URL(String(input)).pathname.replace(/^\/3/, "");
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  if (p === "/tv/1396") {
    return json({
      id: 1396, name: "Breaking Bad", first_air_date: "2008-01-20", poster_path: "/show.jpg",
      seasons: [{ season_number: 1, episode_count: 5, poster_path: null, name: "Season 1" }, { season_number: 2, episode_count: 2, poster_path: null, name: "Season 2" }],
    });
  }
  if (p === "/tv/1396/season/1") {
    return json({
      season_number: 1,
      episodes: [1, 2, 3, 4, 5].map((n) => ({ id: 100 + n, episode_number: n, season_number: 1, name: `E${n}`, air_date: n === 5 ? "2999-01-01" : `2008-01-2${n}` })),
    });
  }
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const { setWriteListener } = await import("../src/lib/atproto/writeObserver.ts");
const { openStore } = await import("../src/lib/appview/store.ts");
const derive = await import("../src/lib/appview/derive.ts");
const { planFor } = await import("../src/lib/appview/backfill.ts");
const store = openStore(":memory:");
setWriteListener((e) => {
  if (e.op === "unknownBatch" || !derive.isIndexedCollection(e.collection)) return;
  if (e.op === "delete") store.applyDelete(e.did, e.collection, e.rkey);
  else store.applyUpsert(e.did, e.collection, e.rkey, e.cid, e.dest.kind === "space" ? "space" : "repo", e.record);
});

const { NextRequest } = await import("next/server");

console.log("API route");
{
  const { GET, PUT, DELETE } = await import("../src/app/api/rating/route.ts");
  const put = (body: unknown) =>
    PUT(new NextRequest("http://x/api/rating", { method: "PUT", headers: { "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }));
  const del = (qs: string) => DELETE(new NextRequest(`http://x/api/rating?${qs}`, { method: "DELETE" }));
  const get = (qs: string) => GET(new NextRequest(`http://x/api/rating?${qs}`));

  for (const [name, body] of [
    ["rating 11", { tmdbId: 1396, rating: 11 }],
    ["rating 7.5", { tmdbId: 1396, rating: 7.5 }],
    ["an episode", { tmdbId: 1396, season: 1, episode: 2, rating: 6 }],
    ["a movie", { tmdbId: 603, mediaType: "movie", rating: 6 }],
    ["precision without date", { tmdbId: 1396, rating: 6, finishedAtPrecision: "month" }],
    ["a future date", { tmdbId: 1396, rating: 6, finishedAt: "2999-01-01T00:00:00Z" }],
    ["a long review", { tmdbId: 1396, rating: 6, review: "x".repeat(3001) }],
    ["not JSON", "nope"],
  ] as const) {
    const res = await put(body);
    check(`PUT ${name} -> 400`, res.status === 400, res.status);
  }
  check("DELETE an episode -> 400", (await del("tmdbId=1396&season=1&episode=2")).status === 400);
  check("nothing written for bad input", ops.length === 0, ops);

  const r1 = await put({ tmdbId: 1396, season: 1, rating: 7, finishedAt: "2026-11-01T08:00:00.000Z", finishedAtPrecision: "month", review: "So good", title: "client" });
  const b1 = (await r1.json()) as { key?: string };
  check("PUT season -> 200 with its key", r1.status === 200 && b1.key === "1396-s1", { status: r1.status, b1 });
  check("one putRecord, public repo, derived key", ops.join() === `put ${RATING_COLLECTION}/1396-s1`, ops);
  const stored = repo.get(`${RATING_COLLECTION}/1396-s1`)!;
  check("title copy from TMDB, the fields as sent", stored.title === "Breaking Bad" && stored.rating === 7 && stored.finishedAtPrecision === "month" && stored.review === "So good", stored);
  const created = stored.createdAt;
  ops.length = 0;
  await new Promise((r) => setTimeout(r, 5));
  await put({ tmdbId: 1396, season: 1, rating: 8 });
  const after = repo.get(`${RATING_COLLECTION}/1396-s1`)!;
  check("rating again: same key, one record, createdAt kept, review cleared", ops.join() === `put ${RATING_COLLECTION}/1396-s1` &&
    [...repo.keys()].filter((k) => k.startsWith(`${RATING_COLLECTION}/`)).length === 1 && after.createdAt === created && after.rating === 8 && !("review" in after), { ops, after });
  ops.length = 0;
  await put({ tmdbId: 1396, season: 1, rating: 8 });
  check("putting the same rating twice is idempotent (one record)", [...repo.keys()].filter((k) => k.startsWith(`${RATING_COLLECTION}/`)).length === 1 && repo.get(`${RATING_COLLECTION}/1396-s1`)!.rating === 8);
  await put({ tmdbId: 1396, rating: 10 });
  check("show rating at <tmdbId>", repo.get(`${RATING_COLLECTION}/1396`)?.rating === 10 && !("season" in repo.get(`${RATING_COLLECTION}/1396`)!));

  console.log("stars optional");
  ops.length = 0;
  const rv = await put({ tmdbId: 1396, season: 2, review: "  Just a note  " });
  const rvb = (await rv.json()) as { rating?: Record<string, unknown> };
  const rvStored = repo.get(`${RATING_COLLECTION}/1396-s2`);
  check("PUT a review with no stars -> 200, one putRecord, no rating field", rv.status === 200 && ops.join() === `put ${RATING_COLLECTION}/1396-s2` && rvStored !== undefined && !("rating" in rvStored) && rvStored.review === "Just a note", { status: rv.status, ops, rvStored, rvb });
  const gr = (await (await get("tmdbId=1396&season=2")).json()) as { rating: { rating: number | null; review: string | null } | null };
  check("GET reads it back: rating null, the review", gr.rating?.rating === null && gr.rating?.review === "Just a note", gr);
  check("indexed by write-through with a NULL rating", store.ratingOf(DID, "1396-s2")?.rating === null && store.ratingOf(DID, "1396-s2")?.review === "Just a note");
  check("History's values skip it (no 0 stars)", !store.ratingValues(DID).has("1396-s2"));
  check("the people lists' stars skip it", !store.ratingsOfSubject([DID], "1396-s2").has(DID));
  ops.length = 0;
  const rz = await put({ tmdbId: 1396, season: 2, rating: 0, review: "Still" });
  check("rating 0 is no stars (not refused)", rz.status === 200 && !("rating" in repo.get(`${RATING_COLLECTION}/1396-s2`)!), rz.status);
  ops.length = 0;
  const rd = await put({ tmdbId: 1396, season: 2, finishedAt: "2026-11-01T08:00:00.000Z", finishedAtPrecision: "month" });
  check("a date alone is a record too", rd.status === 200 && repo.get(`${RATING_COLLECTION}/1396-s2`)?.finishedAtPrecision === "month" && !("review" in repo.get(`${RATING_COLLECTION}/1396-s2`)!));
  ops.length = 0;
  // A stored finished date sent back unchanged keeps its exact stored text.
  repo.set(`${RATING_COLLECTION}/1396-s2`, { $type: RATING_COLLECTION, tmdbId: "1396", season: 2, finishedAt: "2026-11-01T08:00:00Z", finishedAtPrecision: "month", createdAt: "2026-12-01T00:00:00Z" });
  await put({ tmdbId: 1396, season: 2, rating: 6, finishedAt: "2026-11-01T08:00:00Z", finishedAtPrecision: "month" });
  const kept = repo.get(`${RATING_COLLECTION}/1396-s2`)!;
  check("a stored finishedAt sent back as is stays byte for byte", kept.finishedAt === "2026-11-01T08:00:00Z" && kept.finishedAtPrecision === "month" && kept.rating === 6, kept);
  ops.length = 0;
  const empty = await put({ tmdbId: 1396, season: 2 });
  const eb = (await empty.json()) as { rating: unknown };
  check("an empty save clears the record (one deleteRecord), as Clear does", empty.status === 200 && eb.rating === null && ops.join() === `delete ${RATING_COLLECTION}/1396-s2` && !repo.has(`${RATING_COLLECTION}/1396-s2`) && store.ratingOf(DID, "1396-s2") === null, { ops });
  ops.length = 0;
  const empty2 = await put({ tmdbId: 1396, season: 2, rating: null, review: "   " });
  check("...also with null stars and a blank review (a no-op delete when none)", empty2.status === 200 && ops.join() === `delete ${RATING_COLLECTION}/1396-s2`, ops);
  ops.length = 0;

  const g = (await (await get("tmdbId=1396&season=1")).json()) as { rating: { rating: number } | null };
  check("GET reads it (PDS path: index not ready)", g.rating?.rating === 8, g);
  const none = (await (await get("tmdbId=1396&season=2")).json()) as { rating: unknown };
  check("GET an unrated season -> null", none.rating === null);

  console.log("appview write-through");
  const rows = store.showRatings(DID, 1396);
  check("indexed by write-through (show first, then seasons)", rows.map((r) => r.rkey).join() === "1396,1396-s1", rows.map((r) => r.rkey));
  check("index row = the record", store.ratingOf(DID, "1396-s1")?.rating === 8 && store.ratingOf(DID, "1396-s1")?.title === "Breaking Bad");

  ops.length = 0;
  const d = await del("tmdbId=1396&season=1");
  check("DELETE -> 200, one deleteRecord at the key", d.status === 200 && ops.join() === `delete ${RATING_COLLECTION}/1396-s1`, ops);
  check("gone from the repo and the index", !repo.has(`${RATING_COLLECTION}/1396-s1`) && store.ratingOf(DID, "1396-s1") === null);
  check("no space writes ever", !ops.includes("space"));

  console.log("sessions without the rating grant");
  const { PREVIOUS_OAUTH_SCOPE } = await import("../src/lib/atproto/scopes.ts");
  fakeAgent.sessionManager = { getTokenInfo: async () => ({ scope: PREVIOUS_OAUTH_SCOPE }) };
  ops.length = 0;
  const refused = await put({ tmdbId: 1396, season: 2, rating: 5 });
  const rb = (await refused.json()) as { reauth?: boolean; did?: string };
  check("403 { reauth, did } without the global header, nothing written", refused.status === 403 && rb.reauth === true && rb.did === DID && !refused.headers.get("X-Tvlog-Reauth") && ops.length === 0, { status: refused.status, rb, ops });
  check("a delete too", (await del("tmdbId=1396")).status === 403 && ops.length === 0);
  delete fakeAgent.sessionManager;
}

console.log("appview: collection, backfill plan, indexed marker");
{
  check("indexed and on the public stream", derive.isIndexedCollection(RATING_COLLECTION) && (derive.PUBLIC_COLLECTIONS as readonly string[]).includes(RATING_COLLECTION));
  const base = {
    did: "did:plc:x", handle: null, pds: "https://pds.example", diarySpace: null, watchlistSpace: null, addedAt: 0,
    backfillState: "complete" as const, backfillStartedAt: null, backfillCompletedAt: null, backfillError: null,
    backfillPages: null, backfillMs: null, lastReconcileAt: null, favoritesIndexedAt: null, followsIndexedAt: null,
    settingsIndexedAt: null, ratingsIndexedAt: null,
  };
  for (const routing of ["public", "space"] as const) {
    const item = planFor({ ...base, routing, diarySpace: routing === "space" ? "at:space/did:plc:x/at.stim.tv.diary/diary" : null }).find((p) => p.collection === RATING_COLLECTION);
    check(`${routing} account: ratings read from the public repo`, item?.dest.kind === "publicRepo" && item.source === "repo");
  }
  const s = openStore(":memory:");
  const D = "did:plc:bf";
  s.upsertAccount({ did: D, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  check("new account: ratings not indexed yet", s.getAccount(D)?.ratingsIndexedAt === null);
  s.clearStage(D);
  s.stagePage(D, [{ collection: RATING_COLLECTION, rkey: "5-s1", cid: "c1", source: "repo", value: { tmdbId: "5", season: 1, rating: 6, createdAt: "2026-12-01T00:00:00Z" } },
    { collection: RATING_COLLECTION, rkey: "5-s2", cid: "c2", source: "repo", value: { tmdbId: "5", season: 3, rating: 6, createdAt: "2026-12-01T00:00:00Z" } }]);
  s.commitStage(D, ["at.stim.tv.log"], new Set(), { pages: 1, ms: 1, at: 5 });
  check("a backfill without the collection doesn't mark ratings indexed", s.getAccount(D)?.ratingsIndexedAt === null);
  s.clearStage(D);
  s.stagePage(D, [{ collection: RATING_COLLECTION, rkey: "5-s1", cid: "c1", source: "repo", value: { tmdbId: "5", season: 1, rating: 6, createdAt: "2026-12-01T00:00:00Z" } },
    { collection: RATING_COLLECTION, rkey: "5-s2", cid: "c2", source: "repo", value: { tmdbId: "5", season: 3, rating: 6, createdAt: "2026-12-01T00:00:00Z" } }]);
  s.commitStage(D, [RATING_COLLECTION], new Set(), { pages: 1, ms: 1, at: 7 });
  check("a backfill with it does", s.getAccount(D)?.ratingsIndexedAt === 7);
  check("only the usable record is a row (key mismatch skipped)", s.showRatings(D, 5).map((r) => r.rkey).join() === "5-s1");
  check("rows.ratings counts", s.tableCounts().ratings === 1);
  check("ratingValues: key -> rating for the history filter", JSON.stringify([...s.ratingValues(D)]) === '[["5-s1",6]]');
  const plan = s.explain("SELECT rkey, rating FROM ratings WHERE did = ?", D).join(" ");
  check("...one primary-key range, no scan", /USING PRIMARY KEY|USING INDEX/.test(plan) && !/SCAN ratings\b(?! USING)/.test(plan), plan);
}

console.log("migration from production's v17");
{
  const os = await import("node:os");
  const path = await import("node:path");
  const { SCHEMA_VERSION } = await import("../src/lib/appview/store.ts");
  check("ladder ends at v20", SCHEMA_VERSION === 20, SCHEMA_VERSION);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ratings-mig-"));
  const file = path.join(dir, "appview.sqlite");
  // A v17 file: today's schema minus v18's step.
  const v = openStore(file);
  v.upsertAccount({ did: "did:plc:a", handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  v.upsertAccount({ did: "did:plc:b", handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  v.clearStage("did:plc:a");
  v.stagePage("did:plc:a", [{ collection: "at.stim.tv.log", rkey: "3m1", cid: "c", source: "repo", value: { tmdbId: "5", mediaType: "tv", season: 1, episode: 1, createdAt: "2026-01-01T00:00:00Z" } }]);
  v.commitStage("did:plc:a", ["at.stim.tv.log"], new Set(), { pages: 1, ms: 1, at: 1234 });
  v.close();
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const raw = new DatabaseSync(file);
  raw.exec("DROP TABLE ratings; ALTER TABLE accounts DROP COLUMN ratings_indexed_at; PRAGMA user_version = 17;");
  raw.close();
  const m = openStore(file);
  check("v17 opens and migrates to v20", m.schemaVersion() === 20, m.schemaVersion());
  check("existing rows kept", m.derivedCounts("did:plc:a").watches === 1);
  check("a backfilled account is marked as holding its (no) ratings", m.getAccount("did:plc:a")?.ratingsIndexedAt === 1234);
  check("an account never backfilled is not", m.getAccount("did:plc:b")?.ratingsIndexedAt === null);
  m.applyUpsert("did:plc:a", RATING_COLLECTION, "5", "c9", "repo", { tmdbId: "5", rating: 4, createdAt: "2026-12-01T00:00:00Z" });
  check("the new table takes live writes", m.ratingOf("did:plc:a", "5")?.rating === 4);
  m.close();
  const again = openStore(file);
  check("reopening at v20 is a no-op and keeps the rating", again.schemaVersion() === 20 && again.ratingOf("did:plc:a", "5")?.rating === 4);
  again.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("migration v18 -> v19 (stars optional)");
{
  const os = await import("node:os");
  const path = await import("node:path");
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const { RATINGS_MIGRATION } = await import("../src/lib/appview/ratingsStore.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ratings-v19-"));
  const file = path.join(dir, "appview.sqlite");
  const v = openStore(file);
  v.upsertAccount({ did: "did:plc:a", handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  v.close();
  // A v18 file: the ratings table exactly as v18 made it (rating NOT NULL), with rows.
  const raw = new DatabaseSync(file);
  raw.exec("DROP TABLE ratings; ALTER TABLE accounts DROP COLUMN ratings_indexed_at;");
  raw.exec(RATINGS_MIGRATION);
  raw.exec("UPDATE accounts SET ratings_indexed_at = 77;");
  const ins = raw.prepare(`INSERT INTO ratings (did, rkey, tmdb_id, season, episode, rating, finished_at, finished_precision, review, title, created_at, updated_at, updated_ms)
    VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run("did:plc:a", "5", 5, null, 8, "2026-11-01T08:00:00.000Z", "month", "Good", "Show", "2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z", 2);
  ins.run("did:plc:a", "5-s1", 5, 1, 3, null, null, null, null, "2026-12-01T00:00:00Z", "2026-12-01T00:00:00Z", 1);
  let threw = false;
  try {
    ins.run("did:plc:a", "6", 6, null, null, null, null, "r", null, "x", "x", 0);
  } catch {
    threw = true;
  }
  check("set up: v18's rating column refuses NULL", threw);
  raw.exec("PRAGMA user_version = 18;");
  raw.close();
  const m = openStore(file);
  check("v18 opens and migrates to v20", m.schemaVersion() === 20, m.schemaVersion());
  const show = m.ratingOf("did:plc:a", "5");
  check("every row copied as it was", show?.rating === 8 && show.finishedAtPrecision === "month" && show.review === "Good" && show.title === "Show" && show.updatedMs === 2 &&
    m.ratingOf("did:plc:a", "5-s1")?.rating === 3 && m.showRatings("did:plc:a", 5).length === 2, show);
  check("ratings_indexed_at kept (nothing re-read)", m.getAccount("did:plc:a")?.ratingsIndexedAt === 77);
  m.applyUpsert("did:plc:a", RATING_COLLECTION, "6", "c1", "repo", { tmdbId: "6", review: "No stars", createdAt: "2026-12-01T00:00:00Z" });
  check("a starless record is now a row", m.ratingOf("did:plc:a", "6")?.rating === null && m.ratingOf("did:plc:a", "6")?.review === "No stars");
  check("...left out of the stars readers", JSON.stringify([...m.ratingValues("did:plc:a")].sort()) === '[["5",8],["5-s1",3]]' && !m.ratingsOfSubject(["did:plc:a"], "6").has("did:plc:a"));
  check("rows.ratings counts it (counts only)", m.tableCounts().ratings === 3);
  const plan = m.explain("SELECT rkey FROM ratings WHERE tmdb_id = ? AND season IS NULL", 5).join(" ");
  check("the show index is back", /ratings_by_show/.test(plan), plan);
  m.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("mark remaining episodes watched (catch-up, season scope)");
{
  const { POST } = await import("../src/app/api/log/catch-up/route.ts");
  const post = (body: unknown) =>
    POST(new NextRequest("http://x/api/log/catch-up", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  (globalThis as { __tvlogFakeSession?: unknown }).__tvlogFakeSession = {
    did: DID,
    pdsUrl: "https://pds.invalid",
    method: "password",
    diaryMode: { diaryLocation: "repo", noteVisibility: "public", source: "record", checkedAt: Date.now() },
  };
  // The account keeps its own lists; E2 already watched (on the shelf).
  const { LIST_ITEM_COLLECTION, LIST_COLLECTION } = await import("../src/lib/lists.ts");
  for (const t of ["tv_show_watchlist", "currently_watching_tv_shows", "watched_tv_shows"]) {
    repo.set(`${LIST_COLLECTION}/${t}`, { $type: LIST_COLLECTION, listType: t, name: t, createdAt: "2026-01-01T00:00:00Z" });
  }
  repo.set(`${LIST_ITEM_COLLECTION}/1396`, {
    $type: LIST_ITEM_COLLECTION, creativeWorkType: "tv_show", listType: "currently_watching_tv_shows",
    listUri: `at://${DID}/at.stim.tv.list/currently_watching_tv_shows`, identifiers: { tmdbId: "1396" }, title: "Breaking Bad",
    addedAt: "2026-01-01T00:00:00Z", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 2 }],
  });
  check("bad scope -> 400", (await post({ tmdbId: 1396, title: "Breaking Bad", season: 1, scope: "all" })).status === 400);
  const dry = await post({ tmdbId: 1396, title: "Breaking Bad", season: 1, scope: "season", dryRun: true });
  const db = (await dry.json()) as { count?: number; first?: unknown; last?: unknown };
  check("dry run: E1, E3, E4 (E2 watched, E5 not aired)", dry.status === 200 && db.count === 3 && JSON.stringify(db.first) === '{"season":1,"episode":1}' && JSON.stringify(db.last) === '{"season":1,"episode":4}', { status: dry.status, db });
  ops.length = 0;
  const res = await post({ tmdbId: 1396, title: "Breaking Bad", season: 1, scope: "season", watchedAt: "2026-11-01T08:00:00.000Z", watchedAtPrecision: "month" });
  const body = (await res.json()) as { added?: number; error?: string };
  const logs = [...repo.entries()].filter(([k]) => k.startsWith("at.stim.tv.log/")).map(([, v]) => v);
  check("added 3 logs", res.status === 200 && body.added === 3 && logs.length === 3, { status: res.status, body, ops });
  check("the season's episodes, at the finished month", logs.map((l) => l.episode).sort().join() === "1,3,4" &&
    logs.every((l) => l.season === 1 && l.watchedAt === "2026-11-01T08:00:00.000Z" && l.watchedAtPrecision === "month"), logs);
  const item = repo.get(`${LIST_ITEM_COLLECTION}/1396`) as { watchedEpisodes: { episodeNumber: number }[] };
  check("the shelf item holds all four aired episodes", item.watchedEpisodes.map((e) => e.episodeNumber).sort().join() === "1,2,3,4", item.watchedEpisodes);
  const second = (await (await post({ tmdbId: 1396, title: "Breaking Bad", season: 1, scope: "season" })).json()) as { added?: number };
  check("again: nothing left to mark", second.added === 0);
}

console.log("\"Rate season\" when a log finishes a season");
{
  const { seasonJustFinished } = await import("../src/lib/seasonFinished.ts");
  const eps = [1, 2, 3].map((n) => ({ episodeNumber: n, airDate: "2020-01-0" + n })).concat([{ episodeNumber: 4, airDate: "2999-01-01" }]);
  const base = { episodes: eps, season: 1, caughtUp: false, today: "2026-12-17" };
  check("the last unwatched aired episode finishes it (an unaired one doesn't count)", seasonJustFinished({ ...base, watchedBefore: new Set(["1-1", "1-2"]), logged: 3 }));
  check("another one left: not yet", !seasonJustFinished({ ...base, watchedBefore: new Set(["1-1"]), logged: 3 }));
  check("a catch-up with the last episode finishes it", seasonJustFinished({ ...base, watchedBefore: new Set(), logged: 3, caughtUp: true }));
  check("a rewatch in a finished season: no offer", !seasonJustFinished({ ...base, watchedBefore: new Set(["1-1", "1-2", "1-3"]), logged: 2 }));
  check("other seasons' episodes don't count", !seasonJustFinished({ ...base, watchedBefore: new Set(["2-1", "2-2"]), logged: 3 }));
  const ui = fs.readFileSync(new URL("../src/components/EpisodeList.tsx", import.meta.url), "utf8");
  check("the episode rows offer it only when a rating control for the season is on the page", /canRequestRate\(rateKey\) &&\s*seasonJustFinished/.test(ui));
}

console.log("the rating sheet's rules");
{
  const sheet = fs.readFileSync(new URL("../src/components/RatingSheet.tsx", import.meta.url), "utf8");
  check("no checkbox: remaining episodes are marked only for a season with a finished date", !/type="checkbox"/.test(sheet) &&
    /const willMark = isSeason && !done && finishedSet && remaining > 0 \? remaining : 0;/.test(sheet) && /if \(willMark > 0 && finished\.finishedAt\)/.test(sheet));
  check("marked with the finished date and its precision, through the season scope", /watchedAt: finished\.finishedAt, \.\.\.\(finished\.finishedAtPrecision/.test(sheet) && /scope: "season"/.test(sheet));
  check("the heart is in the stars' row, not beside Save", sheet.indexOf("<FavoriteButton") < sheet.indexOf("<StarInput") && sheet.indexOf("<StarInput") < sheet.indexOf("starsLabel(rating)"));
  check("keyboard: the log sheet's handling, and Save in the header while writing", /useSheetKeyboard\(panelRef\)/.test(sheet) && /const writing = keyboardUp && reviewFocused;/.test(sheet) &&
    /useSheetKeyboard\(panelRef\)/.test(fs.readFileSync(new URL("../src/components/LogDialog.tsx", import.meta.url), "utf8")));
}

console.log("History's Rating filter in the sheet");
{
  const hc = fs.readFileSync(new URL("../src/components/HistoryControls.tsx", import.meta.url), "utf8");
  check("offered only when the index holds this history's ratings (or one is already chosen)", /\{\(genres\?\.ratings \|\| filter\.rating !== null\) && \(/.test(hc));
  check("tapping the current minimum clears it; Rated toggles", /setRating\(current \? null : n \* 2\)/.test(hc) && /setRating\(filter\.rating === "rated" \? null : "rated"\)/.test(hc));
  check("a rating chosen on Episodes switches to Seasons", /if \(rating !== null && view === "episodes"\) setView\("seasons"\);/.test(hc));
  const hl = fs.readFileSync(new URL("../src/components/HistoryList.tsx", import.meta.url), "utf8");
  check("Episodes with a rating filter say where ratings are", /Episodes aren’t rated\. Ratings are on seasons and shows\./.test(hl));
  const hs = fs.readFileSync(new URL("../src/components/HistoryShows.tsx", import.meta.url), "utf8");
  check("Seasons and Shows rows show your rating (compact, neutral)", /data-row-rating/.test(hs) && (hs.match(/\.\.\.\(x\.rating \? \{ rating: x\.rating \} : \{\}\)/g) ?? []).length === 2);
  const hr = fs.readFileSync(new URL("../src/lib/historyRatings.ts", import.meta.url), "utf8");
  check("rows take the season's own and the show's own rating", /const key = `\$\{s\.tmdbId\}-s\$\{s\.season\}`;/.test(hr) && /const key = String\(s\.tmdbId\);/.test(hr) && (hr.match(/r\.get\(key\)/g) ?? []).length === 2);
  check("Liked sits in the same row as Rated and the stars, offered when favorites are indexed", /data-liked-filter/.test(hc) && hc.indexOf("data-liked-filter") > hc.indexOf("data-rating-filter") && hc.indexOf("data-liked-filter") < hc.indexOf("Rated\n") && /genres\?\.favorites \|\| filter\.liked/.test(hc));
  check("Liked never switches the view (episodes can be favorites)", !/liked[^\n]*setView/.test(hc));
  const fm = fs.readFileSync(new URL("../src/components/FavoriteMark.tsx", import.meta.url), "utf8");
  const fb = fs.readFileSync(new URL("../src/components/FavoriteButton.tsx", import.meta.url), "utf8");
  check("row hearts: the list heart's colour (FavoriteButton HEART_ON)", /const HEART_ON = "([^"]+)"/.exec(fm)?.[1] === /export const HEART_ON = "([^"]+)"/.exec(fb)?.[1]);
  check("hearts on Episodes, Seasons and Shows rows", /entry\.favorite && <FavoriteMark \/>/.test(fs.readFileSync(new URL("../src/components/HistoryList.tsx", import.meta.url), "utf8")) && /row\.favorite && <FavoriteMark \/>/.test(hs));
  check("own subject only: episode key for episodes, season key for seasons", /f\.has\(`\$\{e\.tmdbId\}-s\$\{e\.season\}e\$\{e\.episode\}`\)/.test(hr) && /const key = `\$\{s\.tmdbId\}-s\$\{s\.season\}`;/.test(hr));
  for (const r of ["src/app/api/history/route.ts", "src/app/history/page.tsx", "src/lib/social/person.ts"]) {
    check(`${r} adds the episode hearts`, /withEpisodeFavorites\(/.test(fs.readFileSync(new URL(`../${r}`, import.meta.url), "utf8")));
  }
  for (const r of ["src/app/api/history/genres/route.ts", "src/app/api/profile/[actor]/history/genres/route.ts"]) {
    check(`${r} says whether favorites are indexed`, /favorites: favoritesIndexed\(/.test(fs.readFileSync(new URL(`../${r}`, import.meta.url), "utf8")));
  }
  for (const r of ["src/app/api/history/seasons/route.ts", "src/app/api/history/shows/route.ts", "src/app/api/profile/[actor]/history/seasons/route.ts", "src/app/api/profile/[actor]/history/shows/route.ts"]) {
    check(`${r} adds the ratings`, /with(Season|Show)Ratings\(/.test(fs.readFileSync(new URL(`../${r}`, import.meta.url), "utf8")));
  }
  check("neutral stars (no colour classes)", /STAR_ON/.test(hc) && !/amber|yellow/.test(hc + fs.readFileSync(new URL("../src/components/Stars.tsx", import.meta.url), "utf8")));
  for (const r of ["src/app/api/history/genres/route.ts", "src/app/api/profile/[actor]/history/genres/route.ts"]) {
    check(`${r} says whether ratings are indexed`, /ratings: ratingsIndexed\(/.test(fs.readFileSync(new URL(`../${r}`, import.meta.url), "utf8")));
  }
}

console.log("show page controls: two rows, status on the year line");
{
  const page = fs.readFileSync(new URL("../src/app/show/[tmdbId]/page.tsx", import.meta.url), "utf8");
  const wb = fs.readFileSync(new URL("../src/components/WatchlistButton.tsx", import.meta.url), "utf8");
  const yl = fs.readFileSync(new URL("../src/components/ShowYearLine.tsx", import.meta.url), "utf8");
  check("row 1: the watchlist control with add-to-list beside it", /<WatchlistButton[\s\S]{0,200}extra=\{addToList\}/.test(page));
  check("row 2: heart then rating; add-to-list joins it when there is no watchlist control", /<FavoriteButton[\s\S]{0,300}<RatingButton/.test(page) && /\{heartAndRating\}\s*\{!watchlistRow && addToList\}/.test(page));
  check("the status is on the year line, not in the watchlist control", /const yearLine = \(\s*<ShowYearLine[\s\S]{0,200}progress=\{progress\}/.test(page) && /<ProgressMark progress=\{progress\} \/>/.test(yl) && !/>Watching</.test(wb) && !/>Watched</.test(wb));
}

setWriteListener(undefined);
console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
