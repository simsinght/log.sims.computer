/**
 * Offline checks for favorites (at.stim.tv.favorite; src/lib/favorites.ts):
 *  - record keys: one per subject (show / season / episode, season 0 too),
 *    valid in the atproto record-key grammar, parsed back to the subject;
 *  - validation: an episode without a season, a movie, bad numbers refused;
 *    a stored record whose key doesn't match its fields, or that isn't TV,
 *    is not read;
 *  - the lexicon file agrees with the code (collection, key, required);
 *  - the API route: PUT writes one putRecord at the derived key into the
 *    PUBLIC repo with TMDB's display copies, DELETE one deleteRecord, bad
 *    input is 400 before any write;
 *  - the appview: write-through indexes and un-indexes a favorite, the
 *    backfill plan reads the collection from the public repo for both
 *    routings, a backfill marks the account's favorites as indexed, Jetstream
 *    takes the collection, and the reader falls back to the PDS.
 * No network, no accounts. Run: node scripts/favorites-check.ts (Node >=
 * 22.18). Exits non-zero on any failure.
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

const fav = await import("../src/lib/favorites.ts");
const {
  FAVORITE_COLLECTION,
  FAVORITE_SEASON_COLLECTION,
  FAVORITE_EPISODE_COLLECTION,
  favoriteRkey,
  parseFavoriteRkey,
  parseSubject,
  toFavorite,
  buildFavoriteRecord,
} = fav;

console.log("record keys");
{
  const cases: [Parameters<typeof favoriteRkey>[0], string][] = [
    [{ tmdbId: 1396, season: null, episode: null }, "1396"],
    [{ tmdbId: 1396, season: 2, episode: null }, "1396-s2"],
    [{ tmdbId: 1396, season: 1, episode: 4 }, "1396-s1e4"],
    [{ tmdbId: 1396, season: 0, episode: null }, "1396-s0"],
    [{ tmdbId: 1396, season: 0, episode: 3 }, "1396-s0e3"],
    [{ tmdbId: 999999999, season: 123, episode: 4567 }, "999999999-s123e4567"],
  ];
  for (const [subject, want] of cases) {
    const got = favoriteRkey(subject);
    check(`${want}: derived`, got === want, got);
    check(`${want}: valid atproto record key`, isValidRecordKey(got));
    check(`${want}: parses back`, JSON.stringify(parseFavoriteRkey(got)) === JSON.stringify(subject), parseFavoriteRkey(got));
  }
  for (const bad of ["", "0", "01", "1396-", "1396-e4", "1396-s", "1396-s01", "1396-s1e", "1396-s1e04", "x1396", "1396-S1E4", "3lxyz"]) {
    check(`"${bad}" is not a favorite key`, parseFavoriteRkey(bad) === null);
  }
}

console.log("validation");
{
  const ok = (r: ReturnType<typeof parseSubject>) => (r.ok ? r.subject : null);
  check("show", JSON.stringify(ok(parseSubject({ tmdbId: 1396 }))) === '{"tmdbId":1396,"season":null,"episode":null}');
  check("season from query strings", JSON.stringify(ok(parseSubject({ tmdbId: "1396", season: "2" }))) === '{"tmdbId":1396,"season":2,"episode":null}');
  check("episode", JSON.stringify(ok(parseSubject({ tmdbId: 1396, season: 1, episode: 4 }))) === '{"tmdbId":1396,"season":1,"episode":4}');
  check("specials season 0", ok(parseSubject({ tmdbId: 1396, season: 0 }))?.season === 0);
  check("mediaType tv accepted", parseSubject({ tmdbId: 1396, mediaType: "tv" }).ok);
  const refused: [string, Record<string, unknown>][] = [
    ["episode without season", { tmdbId: 1396, episode: 4 }],
    ["movie", { tmdbId: 603, mediaType: "movie" }],
    ["unknown mediaType", { tmdbId: 603, mediaType: "podcast" }],
    ["missing tmdbId", {}],
    ["tmdbId 0", { tmdbId: 0 }],
    ["negative season", { tmdbId: 1, season: -1 }],
    ["fractional episode", { tmdbId: 1, season: 1, episode: 1.5 }],
    ["string junk", { tmdbId: "12abc" }],
    ["leading zero", { tmdbId: "012" }],
    ["huge", { tmdbId: 1e12 }],
  ];
  for (const [name, input] of refused) check(`refused: ${name}`, !parseSubject(input).ok);
  const e = parseSubject({ tmdbId: 1, episode: 2 });
  check("episode without season says why", !e.ok && /season/.test(e.error));
}

console.log("records");
{
  const rec = buildFavoriteRecord({ tmdbId: 1396, season: 1, episode: 4 }, { title: " Breaking Bad ", posterUrl: "https://image.tmdb.org/t/p/w342/x.jpg" }, new Date("2026-12-07T10:00:00.000Z"));
  check("built record shape (an episode: its own collection)", JSON.stringify(rec) === JSON.stringify({
    $type: FAVORITE_EPISODE_COLLECTION,
    tmdbId: "1396",
    season: 1,
    episode: 4,
    title: "Breaking Bad",
    posterUrl: "https://image.tmdb.org/t/p/w342/x.jpg",
    createdAt: "2026-12-07T10:00:00.000Z",
  }), rec);
  check("no mediaType written", !("mediaType" in rec));
  const show = buildFavoriteRecord({ tmdbId: 7, season: null, episode: null }, { title: null, posterUrl: "javascript:alert(1)" });
  check("show record has no season/episode/title, drops a non-https poster", !("season" in show) && !("episode" in show) && !("title" in show) && !("posterUrl" in show), show);
  check("reads back", toFavorite("1396-s1e4", rec, FAVORITE_EPISODE_COLLECTION)?.episode === 4);
  check("a season record's $type is the season collection", buildFavoriteRecord({ tmdbId: 1, season: 2, episode: null }, {}).$type === FAVORITE_SEASON_COLLECTION);
  check("a show record's $type is at.stim.tv.favorite", show.$type === FAVORITE_COLLECTION);
  check("legacy: an episode in at.stim.tv.favorite still reads, as an episode", toFavorite("1396-s1e4", rec, FAVORITE_COLLECTION)?.episode === 4 && toFavorite("1396-s1e4", rec)?.collection === FAVORITE_COLLECTION);
  check("an episode record in the season collection is not read", toFavorite("1396-s1e4", rec, FAVORITE_SEASON_COLLECTION) === null);
  check("a show record in the episode collection is not read", toFavorite("7", show, FAVORITE_EPISODE_COLLECTION) === null);
  check("a season record in the episode collection is not read", toFavorite("1-s2", { tmdbId: "1", season: 2, createdAt: "x" }, FAVORITE_EPISODE_COLLECTION) === null);
  check("hostile position ignored", toFavorite("7", { tmdbId: "7", createdAt: "x", position: "a b" })?.position === null && toFavorite("7", { tmdbId: "7", createdAt: "x", position: "x".repeat(65) })?.position === null);
  check("valid position read", toFavorite("7", { tmdbId: "7", createdAt: "x", position: "V" })?.position === "V");
  check("key mismatch not read", toFavorite("1396-s1e5", rec) === null);
  check("show key on an episode record not read", toFavorite("1396", rec) === null);
  check("mediaType movie not read", toFavorite("1396", { tmdbId: "1396", mediaType: "movie", createdAt: "x" }) === null);
  check("mediaType tv read", toFavorite("1396", { tmdbId: "1396", mediaType: "tv", createdAt: "x" }) !== null);
  check("episode without season not read", toFavorite("1396-s0e4", { tmdbId: "1396", episode: 4 }) === null);
  check("string season not read", toFavorite("1396-s1", { tmdbId: "1396", season: "1" }) === null);
  check("not an object", toFavorite("1", null) === null && toFavorite("1", [1]) === null);
}

console.log("lexicon files");
{
  const read = (id: string) => JSON.parse(fs.readFileSync(new URL(`../lexicons/${id}.json`, import.meta.url), "utf8"));
  for (const [id, required, fields] of [
    [FAVORITE_COLLECTION, ["tmdbId", "createdAt"], ["tmdbId", "title", "posterUrl", "position", "createdAt"]],
    [FAVORITE_SEASON_COLLECTION, ["tmdbId", "season", "createdAt"], ["tmdbId", "season", "title", "posterUrl", "createdAt"]],
    [FAVORITE_EPISODE_COLLECTION, ["tmdbId", "season", "episode", "createdAt"], ["tmdbId", "season", "episode", "title", "posterUrl", "createdAt"]],
  ] as const) {
    const lex = read(id);
    const main = lex.defs.main;
    check(`${id}: id is the collection`, lex.id === id);
    check(`${id}: key any (subject-derived keys)`, main.type === "record" && main.key === "any");
    check(`${id}: required ${required.join(" + ")}`, JSON.stringify(main.record.required) === JSON.stringify(required), main.record.required);
    check(`${id}: no mediaType property`, !("mediaType" in main.record.properties));
    check(`${id}: exactly the fields the code writes`, Object.keys(main.record.properties).sort().join() === [...fields].sort().join(), Object.keys(main.record.properties));
    if (id === FAVORITE_COLLECTION) {
      check(`${id}: position is a string of at most 64`, main.record.properties.position.type === "string" && main.record.properties.position.maxLength === 64);
    }
  }
  check("show lexicon: no season/episode any more", !("season" in read(FAVORITE_COLLECTION).defs.main.record.properties));
}

// --- an in-memory PDS behind a fake agent ------------------------------------
const DID = "did:plc:favoritescheck";
const repo = new Map<string, Record<string, unknown>>();
const ops: string[] = [];
let seq = 0;
const fakeAgent = {
  did: DID,
  com: {
    atproto: {
      repo: {
        putRecord: async (p: { repo: string; collection: string; rkey: string; record: Record<string, unknown> }) => {
          ops.push(`put ${p.repo} ${p.collection}/${p.rkey}`);
          repo.set(`${p.collection}/${p.rkey}`, p.record);
          return { data: { uri: `at://${p.repo}/${p.collection}/${p.rkey}`, cid: `c${++seq}` } };
        },
        deleteRecord: async (p: { repo: string; collection: string; rkey: string }) => {
          ops.push(`delete ${p.repo} ${p.collection}/${p.rkey}`);
          repo.delete(`${p.collection}/${p.rkey}`);
          return { data: {} };
        },
        applyWrites: async (p: { repo: string; writes: { $type: string; collection: string; rkey: string; value?: Record<string, unknown> }[] }) => {
          ops.push(`batch ${p.writes.map((w) => `${w.$type.split("#")[1]} ${w.collection}/${w.rkey}`).join(", ")}`);
          for (const w of p.writes) {
            if (w.$type.endsWith("#delete")) repo.delete(`${w.collection}/${w.rkey}`);
            else repo.set(`${w.collection}/${w.rkey}`, w.value!);
          }
          return { data: { results: p.writes.map((w) => ({ uri: `at://${p.repo}/${w.collection}/${w.rkey}`, cid: `c${++seq}` })) } };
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

// TMDB: one show with a season poster for season 2.
globalThis.fetch = (async (input: string | URL) => {
  const p = new URL(String(input)).pathname.replace(/^\/3/, "");
  if (p === "/tv/1396") {
    return new Response(JSON.stringify({
      id: 1396,
      name: "Breaking Bad",
      first_air_date: "2008-01-20",
      poster_path: "/show.jpg",
      seasons: [
        { season_number: 1, episode_count: 7, poster_path: null, name: "Season 1" },
        { season_number: 2, episode_count: 13, poster_path: "/s2.jpg", name: "Season 2" },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const { setWriteListener } = await import("../src/lib/atproto/writeObserver.ts");
const { openStore } = await import("../src/lib/appview/store.ts");
const derive = await import("../src/lib/appview/derive.ts");
const { planFor } = await import("../src/lib/appview/backfill.ts");
const store = openStore(":memory:");
// The service's write-through, reduced to what it does for this collection.
setWriteListener((e) => {
  if (e.op === "unknownBatch" || !derive.isIndexedCollection(e.collection)) return;
  if (e.op === "delete") store.applyDelete(e.did, e.collection, e.rkey);
  else store.applyUpsert(e.did, e.collection, e.rkey, e.cid, e.dest.kind === "space" ? "space" : "repo", e.record);
});

console.log("API route");
{
  const { NextRequest } = await import("next/server");
  const { PUT, DELETE } = await import("../src/app/api/favorite/route.ts");
  const put = (body: unknown) =>
    PUT(new NextRequest("http://x/api/favorite", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }));
  const del = (qs: string) => DELETE(new NextRequest(`http://x/api/favorite?${qs}`, { method: "DELETE" }));

  for (const [name, body] of [
    ["episode without season", { tmdbId: 1396, episode: 4 }],
    ["movie", { tmdbId: 603, mediaType: "movie" }],
    ["not JSON", "nope"],
    ["array", [1]],
  ] as const) {
    const res = await put(body);
    check(`PUT ${name} -> 400`, res.status === 400, res.status);
  }
  check("DELETE episode without season -> 400", (await del("tmdbId=1396&episode=4")).status === 400);
  check("DELETE movie -> 400", (await del("tmdbId=603&mediaType=movie")).status === 400);
  check("nothing written for bad input", ops.length === 0, ops);

  const r1 = await put({ tmdbId: 1396, season: 1, episode: 4, title: "client title" });
  const b1 = (await r1.json()) as { key?: string };
  check("PUT episode -> 200 with its key", r1.status === 200 && b1.key === "1396-s1e4", { status: r1.status, b1 });
  check("one putRecord, public repo, derived key, the episode collection", ops.join() === `put ${DID} ${FAVORITE_EPISODE_COLLECTION}/1396-s1e4`, ops);
  const stored = repo.get(`${FAVORITE_EPISODE_COLLECTION}/1396-s1e4`);
  check("display copies from TMDB (title, show poster)", stored?.title === "Breaking Bad" && stored?.posterUrl === "https://image.tmdb.org/t/p/w342/show.jpg", stored);

  await put({ tmdbId: 1396, season: 2 });
  check("season favorite gets the season's poster", repo.get(`${FAVORITE_SEASON_COLLECTION}/1396-s2`)?.posterUrl === "https://image.tmdb.org/t/p/w342/s2.jpg");
  await put({ tmdbId: 1396 });
  ops.length = 0;
  await put({ tmdbId: 1396 });
  check("favoriting twice: same key, still one record", ops.join() === `put ${DID} ${FAVORITE_COLLECTION}/1396` && [...repo.keys()].filter((k) => k.endsWith("/1396")).length === 1, ops);

  await put({ tmdbId: 4242, title: "Unknown to TMDB" });
  check("TMDB failure: written anyway, client title, no poster", repo.get(`${FAVORITE_COLLECTION}/4242`)?.title === "Unknown to TMDB" && !("posterUrl" in (repo.get(`${FAVORITE_COLLECTION}/4242`) ?? {})));

  console.log("appview write-through + reader");
  const rows = store.favorites(DID);
  check("indexed by write-through", rows.map((r) => r.rkey).sort().join() === "1396,1396-s1e4,1396-s2,4242", rows.map((r) => r.rkey));
  check("index row fields", JSON.stringify(rows.find((r) => r.rkey === "1396-s1e4") && { ...rows.find((r) => r.rkey === "1396-s1e4"), createdAt: "", createdMs: 0 }) ===
    JSON.stringify({ collection: FAVORITE_EPISODE_COLLECTION, rkey: "1396-s1e4", tmdbId: 1396, season: 1, episode: 4, title: "Breaking Bad", posterUrl: "https://image.tmdb.org/t/p/w342/show.jpg", createdAt: "", createdMs: 0, position: null }), rows.find((r) => r.rkey === "1396-s1e4"));

  const { favorites } = await import("../src/lib/appview/readers.ts");
  const fromPds = await favorites(fakeAgent as never);
  check("reader falls back to the PDS (index not ready) with the same favorites", fromPds.map((f) => f.rkey).sort().join() === "1396,1396-s1e4,1396-s2,4242");
  const { getShowWatchState } = await import("../src/lib/showState.ts");
  const st = await getShowWatchState(1396, "check");
  check("show state carries this show's favorite keys", st.favorites.slice().sort().join() === "1396,1396-s1e4,1396-s2", st.favorites);
  check("favoriteEpisodes picks a season's episodes", JSON.stringify(fav.favoriteEpisodes(st.favorites, 1)) === "[4]" && fav.favoriteEpisodes(st.favorites, 2).length === 0);

  ops.length = 0;
  const r2 = await del("tmdbId=1396&season=1&episode=4");
  check(
    "DELETE -> 200: the legacy location, then the episode collection, at the key",
    r2.status === 200 && ops.join() === `delete ${DID} ${FAVORITE_COLLECTION}/1396-s1e4,delete ${DID} ${FAVORITE_EPISODE_COLLECTION}/1396-s1e4`,
    ops,
  );
  check("gone from the repo and the index", !repo.has(`${FAVORITE_EPISODE_COLLECTION}/1396-s1e4`) && !store.favorites(DID).some((r) => r.rkey === "1396-s1e4"));
  check("no space writes ever", !ops.includes("space"));
}

console.log("appview: collection, backfill plan, indexed marker");
{
  check("indexed collection", derive.isIndexedCollection(FAVORITE_COLLECTION));
  check("on the public stream (Jetstream wantedCollections)", (derive.PUBLIC_COLLECTIONS as readonly string[]).includes(FAVORITE_COLLECTION));
  var base = {
    did: "did:plc:x", handle: null, pds: "https://pds.example", diarySpace: null, watchlistSpace: null, addedAt: 0,
    backfillState: "complete" as const, backfillStartedAt: null, backfillCompletedAt: null, backfillError: null,
    backfillPages: null, backfillMs: null, lastReconcileAt: null, favoritesIndexedAt: null, followsIndexedAt: null,
    settingsIndexedAt: null, ratingsIndexedAt: null,
  };
  for (const routing of ["public", "space"] as const) {
    const plan = planFor({ ...base, routing, diarySpace: routing === "space" ? "at:space/did:plc:x/at.stim.tv.diary/diary" : null });
    const item = plan.find((p) => p.collection === FAVORITE_COLLECTION);
    check(`${routing} account: favorites read from the public repo`, item?.dest.kind === "publicRepo" && item.source === "repo");
  }
  const s = openStore(":memory:");
  const D = "did:plc:bf";
  s.upsertAccount({ did: D, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  check("new account: favorites not indexed yet", s.getAccount(D)?.favoritesIndexedAt === null);
  s.stagePage(D, [
    { collection: FAVORITE_COLLECTION, rkey: "10-s1", cid: "a", source: "repo", value: { tmdbId: "10", season: 1, createdAt: "2026-12-01T00:00:00Z" } },
    { collection: FAVORITE_COLLECTION, rkey: "11", cid: "b", source: "repo", value: { tmdbId: "11", createdAt: "2026-12-02T00:00:00Z" } },
    { collection: FAVORITE_COLLECTION, rkey: "12", cid: "c", source: "repo", value: { tmdbId: "99", createdAt: "2026-12-03T00:00:00Z" } },
    { collection: FAVORITE_COLLECTION, rkey: "13", cid: "d", source: "repo", value: { tmdbId: "13", mediaType: "movie", createdAt: "2026-12-03T00:00:00Z" } },
  ]);
  s.commitStage(D, [derive.WATCH], new Set(), { pages: 1, ms: 1, at: 5 });
  check("a backfill without the collection doesn't mark favorites indexed", s.getAccount(D)?.favoritesIndexedAt === null);
  s.stagePage(D, [
    { collection: FAVORITE_COLLECTION, rkey: "10-s1", cid: "a", source: "repo", value: { tmdbId: "10", season: 1, createdAt: "2026-12-01T00:00:00Z" } },
    { collection: FAVORITE_COLLECTION, rkey: "11", cid: "b", source: "repo", value: { tmdbId: "11", createdAt: "2026-12-02T00:00:00Z" } },
    { collection: FAVORITE_COLLECTION, rkey: "12", cid: "c", source: "repo", value: { tmdbId: "99", createdAt: "2026-12-03T00:00:00Z" } },
    { collection: FAVORITE_COLLECTION, rkey: "13", cid: "d", source: "repo", value: { tmdbId: "13", mediaType: "movie", createdAt: "2026-12-03T00:00:00Z" } },
  ]);
  s.commitStage(D, [derive.WATCH, FAVORITE_COLLECTION], new Set(), { pages: 1, ms: 1, at: 6 });
  check("a backfill with only the show collection doesn't either", s.getAccount(D)?.favoritesIndexedAt === null);
  s.stagePage(D, [
    { collection: FAVORITE_COLLECTION, rkey: "10-s1", cid: "a", source: "repo", value: { tmdbId: "10", season: 1, createdAt: "2026-12-01T00:00:00Z" } },
    { collection: FAVORITE_COLLECTION, rkey: "11", cid: "b", source: "repo", value: { tmdbId: "11", createdAt: "2026-12-02T00:00:00Z" } },
    { collection: FAVORITE_COLLECTION, rkey: "12", cid: "c", source: "repo", value: { tmdbId: "99", createdAt: "2026-12-03T00:00:00Z" } },
    { collection: FAVORITE_COLLECTION, rkey: "13", cid: "d", source: "repo", value: { tmdbId: "13", mediaType: "movie", createdAt: "2026-12-03T00:00:00Z" } },
  ]);
  s.commitStage(D, [derive.WATCH, FAVORITE_COLLECTION, FAVORITE_SEASON_COLLECTION, FAVORITE_EPISODE_COLLECTION], new Set(), { pages: 1, ms: 1, at: 7 });
  check("a backfill with all three collections does", s.getAccount(D)?.favoritesIndexedAt === 7);
  const got = s.favorites(D).map((f) => f.rkey);
  check("only usable favorites, newest first (mismatched key and movie skipped)", got.join() === "11,10-s1", got);
  check("raw records kept for all four", s.recordCounts(D)[FAVORITE_COLLECTION] === 4);
  check("tableCounts counts favorite rows", s.tableCounts().favorites === 2);
  s.applyDelete(D, FAVORITE_COLLECTION, "11");
  check("live delete removes the row", s.favorites(D).map((f) => f.rkey).join() === "10-s1");
  // Mid-migration: the legacy season and its moved copy both indexed.
  s.applyUpsert(D, FAVORITE_SEASON_COLLECTION, "10-s1", "e", "repo", { tmdbId: "10", season: 1, createdAt: "2026-12-01T00:00:00Z", position: "V" });
  check("legacy + moved copy: shown once, the new one (a season's position ignored)", JSON.stringify(s.favorites(D).map((f) => [f.collection, f.rkey, f.position])) === JSON.stringify([[FAVORITE_SEASON_COLLECTION, "10-s1", null]]), s.favorites(D));
  check("…and counted once", s.favoriteCounts(D).season === 1);
  check("hasLegacyFavorites: yes", s.hasLegacyFavorites(D));
  s.applyDelete(D, FAVORITE_COLLECTION, "10-s1");
  check("deleting the legacy one leaves the moved one", s.favorites(D).map((f) => f.collection).join() === FAVORITE_SEASON_COLLECTION && !s.hasLegacyFavorites(D));
  for (const c of [FAVORITE_SEASON_COLLECTION, FAVORITE_EPISODE_COLLECTION]) {
    check(`${c}: indexed, on the public stream, in the backfill plan`, derive.isIndexedCollection(c) && (derive.PUBLIC_COLLECTIONS as readonly string[]).includes(c) && planFor({ ...base, routing: "public" }).some((p) => p.collection === c && p.dest.kind === "publicRepo"));
  }
}

console.log("legacy season/episode favorites: the one-time move");
{
  const fa = await import("../src/lib/atproto/favorites.ts");
  repo.clear();
  ops.length = 0;
  repo.set(`${FAVORITE_COLLECTION}/5`, { $type: FAVORITE_COLLECTION, tmdbId: "5", createdAt: "2026-12-01T00:00:00Z" });
  repo.set(`${FAVORITE_COLLECTION}/5-s1`, { $type: FAVORITE_COLLECTION, tmdbId: "5", season: 1, createdAt: "2026-12-01T00:00:00Z", title: "T" });
  repo.set(`${FAVORITE_COLLECTION}/5-s1e2`, { $type: FAVORITE_COLLECTION, tmdbId: "5", season: 1, episode: 2, createdAt: "2026-12-01T00:00:00Z" });
  // An earlier run cut short: the episode's copy already exists.
  repo.set(`${FAVORITE_EPISODE_COLLECTION}/5-s1e2`, { $type: FAVORITE_EPISODE_COLLECTION, tmdbId: "5", season: 1, episode: 2, createdAt: "2026-12-01T00:00:00Z" });
  const before = await fa.listFavorites(fakeAgent as never, DID);
  check("readers take legacy records as their kind, deduped", before.map((f) => `${f.rkey}@${f.collection.split(".").pop()}`).sort().join() === "5-s1@favorite,5-s1e2@favoriteEpisode,5@favorite", before.map((f) => f.rkey));
  const r = await fa.migrateLegacyFavorites(fakeAgent as never, DID);
  check("moved two, done", r.status === "done" && r.moved === 2, r);
  check("one batch: create the season copy, delete both legacy records (the episode's copy not rewritten)", ops.filter((o) => o.startsWith("batch")).join() === `batch create ${FAVORITE_SEASON_COLLECTION}/5-s1, delete ${FAVORITE_COLLECTION}/5-s1, delete ${FAVORITE_COLLECTION}/5-s1e2`, ops);
  check("copy keeps the fields, new $type", JSON.stringify(repo.get(`${FAVORITE_SEASON_COLLECTION}/5-s1`)) === JSON.stringify({ $type: FAVORITE_SEASON_COLLECTION, tmdbId: "5", season: 1, createdAt: "2026-12-01T00:00:00Z", title: "T" }));
  check("the show favorite stays", repo.has(`${FAVORITE_COLLECTION}/5`) && !repo.has(`${FAVORITE_COLLECTION}/5-s1`));
  ops.length = 0;
  const again = await fa.migrateLegacyFavorites(fakeAgent as never, DID);
  check("idempotent: a second run writes nothing", again.status === "done" && again.moved === 0 && !ops.some((o) => o.startsWith("batch")), ops);
  const legacy = Array.from({ length: 120 }, (_, i) => ({ favorite: fav.toFavorite(`9-s1e${i}`, { tmdbId: "9", season: 1, episode: i, createdAt: "x" })!, value: { tmdbId: "9", season: 1, episode: i, createdAt: "x" } }));
  const batches = fa.planFavoritesSplit(legacy, new Set());
  check("planned in batches of 50 records (create + delete each)", batches.length === 3 && batches[0].length === 100 && batches[2].length === 40);
}

console.log("sessions without the season/episode grant");
{
  // A token from before the season/episode split (the six-collection scope).
  const PREVIOUS_OAUTH_SCOPE =
    "atproto repo:at.stim.tv.log repo:at.stim.tv.settings repo:at.stim.tv.favorite repo:at.stim.tv.list repo:at.stim.tv.listItem repo:at.stim.tv.follow";
  const { NextRequest } = await import("next/server");
  const { PUT } = await import("../src/app/api/favorite/route.ts");
  (fakeAgent as Record<string, unknown>).sessionManager = { getTokenInfo: async () => ({ scope: PREVIOUS_OAUTH_SCOPE }) };
  const put = (body: unknown) =>
    PUT(new NextRequest("http://x/api/favorite", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  ops.length = 0;
  const show = await put({ tmdbId: 77 });
  check("a show still works", show.status === 200 && ops.join() === `put ${DID} ${FAVORITE_COLLECTION}/77`, ops);
  ops.length = 0;
  const ep = await put({ tmdbId: 77, season: 1, episode: 1 });
  const body = (await ep.json()) as { reauth?: boolean };
  check("an episode: 403 { reauth } without the global header, nothing written", ep.status === 403 && body.reauth === true && !ep.headers.get("X-Tvlog-Reauth") && ops.length === 0, { status: ep.status, ops });
  const fa = await import("../src/lib/atproto/favorites.ts");
  check("the legacy move is skipped without the grant", (await fa.migrateLegacyFavorites(fakeAgent as never, DID)).status === "no-grant");
  delete (fakeAgent as Record<string, unknown>).sessionManager;
}

console.log("Activity events from the new collections");
{
  const feed = await import("../src/lib/friends/feed.ts");
  const now = Date.parse("2026-12-08T00:00:00Z");
  const v = (c: string, rkey: string, value: Record<string, unknown>) => feed.deriveNetworkEvent(c, rkey, value, now);
  const ep = v(FAVORITE_EPISODE_COLLECTION, "5-s2e5", { tmdbId: "5", season: 2, episode: 5, createdAt: "2026-12-07T23:00:00Z" });
  check("an episode favorite is a favorite event (S2E5)", ep.ok && ep.row.kind === "favorite" && ep.row.season === 2 && ep.row.episode === 5);
  const se = v(FAVORITE_SEASON_COLLECTION, "5-s2", { tmdbId: "5", season: 2, createdAt: "2026-12-07T23:00:00Z" });
  check("a season favorite is too", se.ok && se.row.season === 2 && se.row.episode === null);
  check("a legacy episode in at.stim.tv.favorite still parses", v(FAVORITE_COLLECTION, "5-s2e5", { tmdbId: "5", season: 2, episode: 5, createdAt: "2026-12-07T23:00:00Z" }).ok);
  check("an episode in the season collection is invalid", !v(FAVORITE_SEASON_COLLECTION, "5-s2e5", { tmdbId: "5", season: 2, episode: 5, createdAt: "2026-12-07T23:00:00Z" }).ok);
  check("a season in the episode collection is invalid", !v(FAVORITE_EPISODE_COLLECTION, "5-s2", { tmdbId: "5", season: 2, createdAt: "2026-12-07T23:00:00Z" }).ok);
  check("the network socket takes all three", feed.FAVORITE_COLLECTION_NSIDS.every((c) => feed.EVENT_COLLECTION_NSIDS.includes(c)));
}

console.log("the profile's Favorites row");
{
  const f = (rkey: string) => fav.toFavorite(rkey, { tmdbId: rkey.split("-")[0], ...(rkey.includes("-s") ? { season: Number(/-s(\d+)/.exec(rkey)![1]) } : {}), ...(rkey.includes("e") ? { episode: Number(/e(\d+)$/.exec(rkey)![1]) } : {}), createdAt: "x" }, rkey.includes("e") ? FAVORITE_EPISODE_COLLECTION : rkey.includes("-s") ? FAVORITE_SEASON_COLLECTION : FAVORITE_COLLECTION)!;
  check("shows first", fav.favoriteRowKind([f("9-s1"), f("7"), f("5-s1e2")]) === "show");
  check("only a season favorite (Arcane S1): the row shows seasons", fav.favoriteRowKind([f("94605-s1")]) === "season");
  check("then episodes", fav.favoriteRowKind([f("5-s1e2")]) === "episode");
  check("none: no kind", fav.favoriteRowKind([]) === null);
  const rows = fs.readFileSync(new URL("../src/components/ProfileRows.tsx", import.meta.url), "utf8");
  check("the section renders nothing for an empty row", /const row = kind \? favorites\.filter\(\(f\) => favoriteKind\(f\) === kind\) : \[\];\s*if \(row\.length === 0\) return null;/.test(rows));
  const own = fs.readFileSync(new URL("../src/app/profile/page.tsx", import.meta.url), "utf8");
  check("your profile reads all three kinds for the row", /favoriteSections\(agent, \{ show: n, season: n, episode: n \}\)/.test(own));
}

setWriteListener(undefined);
console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
