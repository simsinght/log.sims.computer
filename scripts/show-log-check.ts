/**
 * Offline checks for logging a whole show (the show rating sheet's "Mark seasons watched";
 * src/lib/showLog.ts, the catch-up route's "through" scope):
 *  - which episodes get marked: aired only, regular seasons only (no
 *    specials), nothing already on the shelf, in order;
 *  - the slider's numbers: per-season counts, the floor (already watched:
 *    the sheet only adds), clamping, how many a stop marks, the write cost;
 *  - the route: a dry run answers per-season counts; a save logs exactly
 *    those episodes at one date and precision and puts them on the shelf;
 *    again: nothing; a known-refused budget answers 429 before any write;
 *    a log run refused halfway answers how many landed, takes the rest back
 *    off the shelf, and a retry writes only what is missing;
 *  - the shelf only gains episodes whose logs landed: when the shelf put
 *    after the logs fails, the answer says so (shelfBehind, retrySafe), and
 *    with the index ready a retry logs nothing twice and heals the shelf;
 *  - the "before" scope (the log sheet's Catch up) still logs up to its
 *    target and puts the target on the shelf.
 * No network, no accounts. Run: node scripts/show-log-check.ts.
 */
import "./app-loader.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const L = await import("../src/lib/showLog.ts");

console.log("which episodes, and the slider's numbers");
{
  const today = "2026-12-21";
  const ep = (n: number, airDate: string | null) => ({ episodeNumber: n, airDate, tmdbId: `e${n}` });
  const seasons = [
    { season: 0, episodes: [ep(1, "2010-01-01")] },
    { season: 1, episodes: [ep(1, "2011-01-01"), ep(2, "2011-01-08"), ep(3, "2011-01-15")] },
    { season: 2, episodes: [ep(1, "2012-01-01"), ep(2, "2012-01-08")] },
    { season: 3, episodes: [ep(1, "2026-12-01"), ep(2, "2026-12-21"), ep(3, "2026-12-28"), ep(4, null)] },
    { season: 4, episodes: [ep(1, "2027-03-01")] },
  ];
  const watched = new Set(["1-1", "1-2", "1-3", "2-1"]);
  const regular = seasons.filter((s) => s.season >= 1);
  const picked = L.pickCandidates(regular, watched, today);
  check("aired, unwatched, regular, in order", picked.map((c) => `${c.season}-${c.episode}`).join() === "2-2,3-1,3-2", picked);
  check("specials only when asked for", L.pickCandidates([seasons[0]], new Set(), today).length === 1);
  check("the 'before' scope stops at its episode", L.pickCandidates(regular.filter((s) => s.season <= 2), new Set(), today, { season: 2, episode: 2 }).map((c) => `${c.season}-${c.episode}`).join() === "1-1,1-2,1-3,2-1");
  const counts = L.seasonCounts(seasons, watched, today);
  check("each season's last aired date (the sheet's Air date)", counts.map((c) => c.lastAired).join() === "2011-01-15,2012-01-08,2026-12-21", counts);
  check("counts: regular seasons with an aired episode", JSON.stringify(counts.map(({ lastAired: _l, ...c }) => c)) === JSON.stringify([
    { season: 1, aired: 3, unwatched: 0 }, { season: 2, aired: 2, unwatched: 1 }, { season: 3, aired: 2, unwatched: 2 },
  ]), counts);
  check("watched through: the fully watched seasons from the first", L.watchedThrough(counts) === 1);
  check("floor: the first season not fully watched", L.sliderFloor(counts) === 2 && L.sliderFloor([{ season: 1, aired: 1, unwatched: 1 }]) === 1);
  const allWatched = counts.map((c) => ({ ...c, unwatched: 0 }));
  check("all watched: the floor is the last season", L.sliderFloor(allWatched) === 3 && L.clampStop(1, allWatched) === 3);
  const twoWatched = [{ season: 1, aired: 3, unwatched: 0 }, { season: 2, aired: 2, unwatched: 0 }, { season: 3, aired: 2, unwatched: 2 }];
  check("can't go below what is watched (the sheet only adds)", L.clampStop(1, twoWatched) === 3 && L.clampStop(0, twoWatched) === 3);
  check("can't go past the last season", L.clampStop(9, counts) === 3);
  check("no seasons: stop 0", L.clampStop(3, []) === 0);
  check("marks: up to the stop", L.toMark(counts, 1) === 0 && L.toMark(counts, 2) === 1 && L.toMark(counts, 3) === 3);
  check("cost: a create each plus the shelf update; nothing for none", L.markCost(304) === 2 + 304 * 3 && L.markCost(0) === 0);
  check("aired seasons from the show detail", L.airedSeasonNumbers({ seasons: [{ seasonNumber: 0 }, { seasonNumber: 2 }, { seasonNumber: 1 }, { seasonNumber: 3 }], lastAired: { season: 2 } }, today).join() === "1,2");
  check("nothing aired: no seasons", L.airedSeasonNumbers({ seasons: [{ seasonNumber: 1 }], lastAired: null }, today).length === 0);
}

console.log("aired seasons when specials air too");
{
  const today = "2026-12-21";
  const sn = (seasonNumber: number, airDate: string | null) => ({ seasonNumber, airDate });
  // Seasons 1 and 2 aired, season 3 announced with its episodes listed and a
  // premiere next year; specials (season 0, sorted last as tmdb.ts does).
  const seasons = [sn(1, "2020-01-01"), sn(2, "2022-01-01"), sn(3, "2027-02-01"), sn(0, "2019-06-01")];
  const aired = (lastAired: { season: number } | null, nextToAir: { season: number; episode: number } | null = null, list = seasons) =>
    L.airedSeasonNumbers({ seasons: list, lastAired, nextToAir }, today).join();
  check("a special aired last: the regular seasons that premiered", aired({ season: 0 }) === "1,2", aired({ season: 0 }));
  check("a special aired between seasons (newest aired is regular): up to it", aired({ season: 2 }) === "1,2" && aired({ season: 1 }) === "1");
  check("an unaired final season (episodes listed, premiere ahead): never offered", aired({ season: 2 }, { season: 3, episode: 1 }) === "1,2" && aired({ season: 0 }, { season: 3, episode: 1 }) === "1,2");
  check("only specials aired: no regular season", aired({ season: 0 }, null, [sn(1, "2027-02-01"), sn(0, "2026-11-01")]) === "" && aired({ season: 0 }, null, [sn(1, null), sn(0, "2026-11-01")]) === "");
  check("a special last, no premiere dates: the next episode says (ep 1: the seasons before; later: its season too)",
    aired({ season: 0 }, { season: 3, episode: 1 }, [sn(1, null), sn(2, null), sn(3, null)]) === "1,2" &&
    aired({ season: 0 }, { season: 2, episode: 4 }, [sn(1, null), sn(2, null), sn(3, null)]) === "1,2");
  check("a special last: an undated season before a premiered one counts", aired({ season: 0 }, null, [sn(1, null), sn(2, "2022-01-01"), sn(3, "2027-02-01")]) === "1,2");
  // The show page's Review: fully watched over exactly those seasons.
  const ep = (n: number, airDate: string | null) => ({ episodeNumber: n, airDate, tmdbId: null });
  const bySeason: Record<number, { episodeNumber: number; airDate: string | null; tmdbId: null }[]> = {
    1: [ep(1, "2020-01-01"), ep(2, "2020-01-08")],
    2: [ep(1, "2022-01-01"), ep(2, "2022-01-08")],
    3: [ep(1, "2027-02-01"), ep(2, "2027-02-08")],
  };
  const read = L.airedSeasonNumbers({ seasons, lastAired: { season: 0 }, nextToAir: null }, today).map((s) => ({ season: s, episodes: bySeason[s] }));
  const all = new Set(["1-1", "1-2", "2-1", "2-2"]);
  check("a special aired last: every aired regular episode logged is fully watched", L.fullyWatched(read, all, today));
  check("…and one missing is not", !L.fullyWatched(read, new Set(["1-1", "1-2", "2-1"]), today));
  const counts = L.seasonCounts(read, new Set(["1-1", "1-2"]), today);
  check("…and the slider offers (and marks) seasons 1-2 only", counts.map((c) => c.season).join() === "1,2" && L.toMark(counts, 2) === 2);
}

console.log("the season list's aired counts (N of M watched)");
{
  const today = "2026-12-21";
  const s = (seasonNumber: number, episodeCount: number, airDate: string | null) => ({ seasonNumber, episodeCount, airDate });
  // Season 2 airing (5 of 10 out), season 3 announced with episodes listed.
  const seasons = [s(1, 8, "2024-01-01"), s(2, 10, "2026-11-20"), s(3, 6, "2027-03-01"), s(0, 3, "2023-01-01")];
  const counts = (lastAired: { season: number; episode: number } | null, nextToAir: { season: number; episode: number } | null = null, list = seasons) =>
    L.airedEpisodeCounts({ seasons: list, lastAired, nextToAir }, today);
  const airing = counts({ season: 2, episode: 5 }, { season: 2, episode: 6 });
  check("airing season: its aired episodes; earlier: all; unaired: none; specials: all", JSON.stringify(airing) === JSON.stringify({ 0: 3, 1: 8, 2: 5, 3: 0 }), airing);
  const special = counts({ season: 0, episode: 3 }, { season: 2, episode: 6 });
  check("a special aired last: the next episode bounds its season", special[1] === 8 && special[2] === 5 && special[3] === 0, special);
  const between = counts({ season: 0, episode: 3 }, { season: 3, episode: 1 }, [s(1, 8, "2024-01-01"), s(2, 10, "2025-01-01"), s(3, 6, "2027-03-01")]);
  check("a special between seasons: the finished seasons whole, the next none", between[1] === 8 && between[2] === 10 && between[3] === 0, between);
  check("nothing aired: none", counts(null)[1] === 0);
  check("never over the season's count (numbering across seasons)", counts({ season: 2, episode: 14 })[2] === 10);
  const fs = await import("node:fs");
  const list = fs.readFileSync(new URL("../src/components/SeasonList.tsx", import.meta.url), "utf8");
  const showPage = fs.readFileSync(new URL("../src/app/show/[tmdbId]/page.tsx", import.meta.url), "utf8");
  const seasonPage = fs.readFileSync(new URL("../src/app/show/[tmdbId]/season/[season]/page.tsx", import.meta.url), "utf8");
  check("the list's progress and the season page's count aired episodes",
    /const episodeCount = aired\[season\.seasonNumber\] \?\? season\.episodeCount;[\s\S]{0,3000}episodeCount=\{episodeCount\}/.test(list) &&
    /const aired = airedEpisodeCounts\(show, todayIso\(\)\);[\s\S]*aired=\{aired\}/.test(showPage) &&
    /episodeCount=\{airedHere\}/.test(seasonPage));
}

console.log("the year line's watched percentage (specials never count)");
{
  const today = "2026-12-21";
  const s = (seasonNumber: number, episodeCount: number, airDate: string | null) => ({ seasonNumber, episodeCount, airDate });
  // 8 + 5 aired regular episodes (season 2 airing), 3 specials.
  const show = { seasons: [s(1, 8, "2024-01-01"), s(2, 10, "2026-11-20"), s(0, 3, "2023-01-01")], lastAired: { season: 2, episode: 5 }, nextToAir: { season: 2, episode: 6 } };
  const ep = (seasonNumber: number, episodeNumber: number) => ({ seasonNumber, episodeNumber });
  const pct = (w: { seasonNumber: number; episodeNumber: number }[]) => L.airedWatchedPercent(show, w, today);
  check("nothing logged: 0", pct([]) === 0);
  check("specials alone: 0", pct([ep(0, 1), ep(0, 2), ep(0, 3)]) === 0);
  check("unaired episodes don't count", pct([ep(2, 7)]) === 0);
  check("rounded down: 6 of 13 is 46", pct([1, 2, 3, 4, 5, 6].map((n) => ep(1, n))) === 46);
  check("repeats count once", pct([ep(1, 1), ep(1, 1), ep(1, 2)]) === 15);
  const all = [...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ep(1, n)), ...[1, 2, 3, 4, 5].map((n) => ep(2, n))];
  check("every aired episode: still 99 (only fullyWatched says done)", pct(all) === 99);
  const big = { seasons: [s(1, 500, "2000-01-01")], lastAired: { season: 1, episode: 500 } };
  check("one of 500: at least 1", L.airedWatchedPercent(big, [ep(1, 1)], today) === 1);
  check("nothing aired: null", L.airedWatchedPercent({ seasons: [s(1, 8, "2027-01-01")], lastAired: null }, [], today) === null);
}

console.log("the year line's status follows what was watched, on any shelf");
{
  const today = "2026-12-21";
  const ten = { seasons: [{ seasonNumber: 1, episodeCount: 10, airDate: "2020-01-01" }], lastAired: { season: 1, episode: 10 } };
  const three = [1, 2, 3].map((n) => ({ seasonNumber: 1, episodeNumber: n }));
  const p = L.showProgress("watchlist", false, L.airedWatchedPercent(ten, three, today));
  check("on the watchlist with 3 of 10 watched: the eye, 30%", p?.kind === "watching" && p.percent === 30, p);
  check("on the watchlist, nothing watched: nothing", L.showProgress("watchlist", false, L.airedWatchedPercent(ten, [], today)) === null);
  check("on the watchlist, every episode logged: the green eye", L.showProgress("watchlist", true, 99)?.kind === "watched");
  check("on no shelf with episodes logged: the eye", L.showProgress("none", false, 40)?.kind === "watching");
  check("shelved Watching with nothing logged: the eye, as before", L.showProgress("watching", false, 0)?.kind === "watching");
  check("shelved Watched: the green eye, as before", L.showProgress("watched", false, null)?.kind === "watched");
  check("nothing at all: nothing", L.showProgress("none", false, 0) === null && L.showProgress(null, false, null) === null);
  const fs = await import("node:fs");
  const page = fs.readFileSync(new URL("../src/app/show/[tmdbId]/page.tsx", import.meta.url), "utf8");
  check("the show page's year line uses it", /const progress = showProgress\(listState, done, airedWatchedPercent\(show, state\.watched, todayIso\(\)\)\);/.test(page));
}

// --- an in-memory PDS behind a fake agent ------------------------------------
const DID = "did:plc:showlogcheck";
const repo = new Map<string, Record<string, unknown>>();
const ops: string[] = [];
let seq = 0;
// When set, the nth applyWrites call (1-based) is refused for the rate limit.
let refuseApplyWrites: number | null = null;
let applyCalls = 0;
// When > 0, the nth putRecord of a shelf item from now fails (1 = the next).
let failShelfPut = 0;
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
          if (failShelfPut > 0 && p.collection === "at.stim.tv.listItem" && --failShelfPut === 0) {
            throw Object.assign(new Error("upstream failure"), { status: 502, error: "InternalServerError" });
          }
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
          applyCalls++;
          if (refuseApplyWrites !== null && applyCalls === refuseApplyWrites) {
            throw Object.assign(new Error("RateLimitExceeded"), {
              status: 429,
              error: "RateLimitExceeded",
              headers: { "ratelimit-reset": String(Math.floor(Date.now() / 1000) + 900) },
            });
          }
          const results = p.writes.map((w) => {
            const rkey = w.rkey ?? `tid${++seq}`;
            ops.push(`${w.$type.split("#")[1]} ${w.collection}/${rkey}`);
            repo.set(`${w.collection}/${rkey}`, w.value!);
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
(globalThis as { __tvlogFakeSession?: unknown }).__tvlogFakeSession = {
  did: DID,
  pdsUrl: "https://pds.invalid",
  method: "password",
  diaryMode: { diaryLocation: "repo", noteVisibility: "public", source: "record", checkedAt: Date.now() },
};

// TMDB. Show 70523: specials, S1 (3 aired), S2 (3 aired, the third not yet).
// Show 456: one season of 250 aired episodes (two batches of logs).
globalThis.fetch = (async (input: string | URL) => {
  const p = new URL(String(input)).pathname.replace(/^\/3/, "");
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  const season = (n: number, count: number, unairedFrom = Infinity) => ({
    season_number: n,
    episodes: Array.from({ length: count }, (_, i) => ({
      id: n * 1000 + i + 1, episode_number: i + 1, season_number: n, name: `E${i + 1}`,
      air_date: i + 1 >= unairedFrom ? "2999-01-01" : "2017-12-01",
    })),
  });
  if (p === "/tv/70523") {
    return json({
      id: 70523, name: "Dark", first_air_date: "2017-12-01", poster_path: "/p.jpg", status: "Ended",
      seasons: [0, 1, 2].map((n) => ({ season_number: n, episode_count: 3, poster_path: null, name: `S${n}` })),
    });
  }
  if (p === "/tv/70523/season/0") return json(season(0, 2));
  if (p === "/tv/70523/season/1") return json(season(1, 3));
  if (p === "/tv/70523/season/2") return json(season(2, 3, 3));
  if (p === "/tv/456") {
    return json({ id: 456, name: "Long", first_air_date: "1989-12-17", poster_path: null, seasons: [{ season_number: 1, episode_count: 250, poster_path: null, name: "S1" }] });
  }
  if (p === "/tv/456/season/1") return json(season(1, 250));
  return new Response("{}", { status: 404 });
}) as typeof fetch;

const { NextRequest } = await import("next/server");
const { POST } = await import("../src/app/api/log/catch-up/route.ts");
const post = (body: unknown) =>
  POST(new NextRequest("http://x/api/log/catch-up", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const { LIST_ITEM_COLLECTION, LIST_COLLECTION } = await import("../src/lib/lists.ts");
for (const t of ["tv_show_watchlist", "currently_watching_tv_shows", "watched_tv_shows"]) {
  repo.set(`${LIST_COLLECTION}/${t}`, { $type: LIST_COLLECTION, listType: t, name: t, createdAt: "2026-01-01T00:00:00Z" });
}
const logsOf = (tmdbId: string) =>
  [...repo.entries()].filter(([k, v]) => k.startsWith("at.stim.tv.log/") && v.tmdbId === tmdbId).map(([, v]) => v);
const shelf = (tmdbId: number) =>
  ((repo.get(`${LIST_ITEM_COLLECTION}/${tmdbId}`) as { watchedEpisodes?: { seasonNumber: number; episodeNumber: number }[] } | undefined)?.watchedEpisodes ?? [])
    .map((e) => `${e.seasonNumber}-${e.episodeNumber}`)
    .sort();

console.log("the route's \"through\" scope");
{
  // S1E1 already watched (on the shelf).
  repo.set(`${LIST_ITEM_COLLECTION}/70523`, {
    $type: LIST_ITEM_COLLECTION, creativeWorkType: "tv_show", listType: "currently_watching_tv_shows",
    listUri: `at://${DID}/at.stim.tv.list/currently_watching_tv_shows`, identifiers: { tmdbId: "70523" }, title: "Dark",
    addedAt: "2026-01-01T00:00:00Z", watchedEpisodes: [{ seasonNumber: 1, episodeNumber: 1 }],
  });
  const dry = await post({ tmdbId: 70523, title: "Dark", season: 2, scope: "through", dryRun: true });
  const db = (await dry.json()) as { count?: number; seasons?: unknown; max?: number };
  check("dry run: count, per-season counts, the cap", dry.status === 200 && db.count === 4 && typeof db.max === "number" &&
    JSON.stringify((db.seasons as { lastAired?: string }[]).map(({ lastAired: _l, ...c }) => c)) === JSON.stringify([{ season: 1, aired: 3, unwatched: 2 }, { season: 2, aired: 2, unwatched: 2 }]), db);
  check("a dry run writes nothing", ops.length === 0, ops);

  const res = await post({ tmdbId: 70523, title: "Dark", season: 2, scope: "through", watchedAt: "2025-12-01T12:00:00.000Z", watchedAtPrecision: "month" });
  const body = (await res.json()) as { added?: number };
  const logs = logsOf("70523");
  check("logs the 4 aired, unwatched regular episodes", res.status === 200 && body.added === 4 && logs.length === 4, { status: res.status, body });
  check("...S1E2, S1E3, S2E1, S2E2 (no specials, nothing unaired, S1E1 not again)",
    logs.map((l) => `${l.season}-${l.episode}`).sort().join() === "1-2,1-3,2-1,2-2", logs);
  check("...all on the one date, at its precision, as TV logs",
    logs.every((l) => l.watchedAt === "2025-12-01T12:00:00.000Z" && l.watchedAtPrecision === "month" && l.mediaType === "tv"), logs);
  const written = new Set(ops.map((o) => o.split(" ")[1].split("/")[0]));
  check("writes only logs and the shelf item", [...written].every((c) => c === "at.stim.tv.log" || c === LIST_ITEM_COLLECTION), [...written]);
  check("the shelf holds every aired episode", shelf(70523).join() === "1-1,1-2,1-3,2-1,2-2", shelf(70523));
  const again = (await (await post({ tmdbId: 70523, title: "Dark", season: 2, scope: "through", watchedAt: "2025-12-01T12:00:00.000Z", watchedAtPrecision: "month" })).json()) as { added?: number };
  check("again: nothing written twice", again.added === 0 && logsOf("70523").length === 4);
  check("bad scope still 400", (await post({ tmdbId: 70523, title: "Dark", season: 2, scope: "all" })).status === 400);
}

console.log("budget and partial failure");
{
  const budget = await import("../src/lib/atproto/writeBudget.ts");
  // The server reported 10 points left this hour: a 250-episode job (752) is
  // refused before anything is written.
  const reset = Math.floor(Date.now() / 1000) + 1200;
  budget.observeWrite(DID, "pds.invalid", { "ratelimit-limit": "5000", "ratelimit-remaining": "10", "ratelimit-reset": String(reset), "ratelimit-policy": "5000;w=3600" }, 3);
  ops.length = 0;
  const refused = await post({ tmdbId: 456, title: "Long", season: 1, scope: "through", watchedAt: "2025-12-01T12:00:00.000Z", watchedAtPrecision: "month" });
  const rb = (await refused.json()) as { error?: string };
  check("over the known budget: 429 with when, nothing written", refused.status === 429 && ops.length === 0 && typeof rb.error === "string", { status: refused.status, rb, ops });
  budget.resetBudgets();

  // The second batch of logs is refused: 200 of 250 land.
  ops.length = 0;
  applyCalls = 0;
  refuseApplyWrites = 2;
  const partial = await post({ tmdbId: 456, title: "Long", season: 1, scope: "through", watchedAt: "2025-12-01T12:00:00.000Z", watchedAtPrecision: "month" });
  const pb = (await partial.json()) as { added?: number; total?: number; error?: string; shelfFixed?: boolean };
  check("partly written: the refusal's status, how many landed", partial.status === 429 && pb.added === 200 && pb.total === 250 && pb.shelfFixed === undefined, { status: partial.status, pb });
  check("200 logs exist", logsOf("456").length === 200);
  check("the shelf claims only what was logged", shelf(456).length === 200, shelf(456).length);
  budget.resetBudgets();
  refuseApplyWrites = null;
  const retry = await post({ tmdbId: 456, title: "Long", season: 1, scope: "through", watchedAt: "2025-12-01T12:00:00.000Z", watchedAtPrecision: "month" });
  const rtb = (await retry.json()) as { added?: number };
  const all = logsOf("456");
  check("a retry writes only the missing 50", retry.status === 200 && rtb.added === 50 && all.length === 250, { status: retry.status, rtb, n: all.length });
  check("...each episode logged exactly once", new Set(all.map((l) => `${l.season}-${l.episode}`)).size === 250);
  check("...and the shelf holds all 250", shelf(456).length === 250);
}

console.log("the shelf put after the logs fails");
{
  // Show 64396-like: one season of 3 (reuse 70523's S1 via a fresh show id).
  repo.delete(`${LIST_ITEM_COLLECTION}/70523`);
  for (const [k, v] of [...repo.entries()]) if (k.startsWith("at.stim.tv.log/") && v.tmdbId === "70523") repo.delete(k);
  const datePost = () => post({ tmdbId: 70523, title: "Dark", season: 2, scope: "through", watchedAt: "2025-12-01T12:00:00.000Z", watchedAtPrecision: "month" });

  // Index not ready: the logs land, the shelf doesn't list them, and the
  // answer says a retry isn't safe.
  failShelfPut = 1; // the first shelf write is a create (no item yet); the put after the logs fails
  const r1 = await datePost();
  const b1 = (await r1.json()) as { added?: number; total?: number; shelfBehind?: boolean; retrySafe?: boolean };
  check("shelf put fails: an error status with added, shelfBehind, retrySafe false", r1.status >= 400 && b1.added === 5 && b1.total === 5 && b1.shelfBehind === true && b1.retrySafe === false, { status: r1.status, b1 });
  check("...5 logs, and the shelf lists none of them", logsOf("70523").length === 5 && shelf(70523).length === 0, { logs: logsOf("70523").length, shelf: shelf(70523) });

  // With the index ready (it holds those logs), a retry logs nothing twice
  // and puts them on the shelf.
  (globalThis as { __tvlogFakeReadyStore?: unknown }).__tvlogFakeReadyStore = {
    watchRecordsForShow: (_did: string, tmdbId: number | string) =>
      [...repo.entries()].filter(([k, v]) => k.startsWith("at.stim.tv.log/") && v.tmdbId === String(tmdbId)).map(([k, value]) => ({ rkey: k.split("/")[1], value })),
  };
  const dry = (await (await post({ tmdbId: 70523, title: "Dark", season: 2, scope: "through", dryRun: true })).json()) as { count?: number };
  check("index ready: the dry run counts the logged ones as watched", dry.count === 0, dry);
  const r2 = await datePost();
  const b2 = (await r2.json()) as { added?: number };
  check("retry: nothing logged twice", r2.status === 200 && b2.added === 0 && logsOf("70523").length === 5, { status: r2.status, b2 });
  check("...and the shelf now lists all five", shelf(70523).join() === "1-1,1-2,1-3,2-1,2-2", shelf(70523));

  // Shelf put fails again with the index ready: retrySafe.
  repo.delete(`${LIST_ITEM_COLLECTION}/456`);
  for (const [k, v] of [...repo.entries()]) if (k.startsWith("at.stim.tv.log/") && v.tmdbId === "456") repo.delete(k);
  failShelfPut = 1; // the first shelf write is a create (no item yet); the put after the logs fails
  const r3 = await post({ tmdbId: 456, title: "Long", season: 1, scope: "through", watchedAt: "2025-12-01T12:00:00.000Z", watchedAtPrecision: "month" });
  const b3 = (await r3.json()) as { shelfBehind?: boolean; retrySafe?: boolean; added?: number };
  check("index ready: shelfBehind with retrySafe true", b3.shelfBehind === true && b3.retrySafe === true && b3.added === 250, b3);
  failShelfPut = 0;
  (globalThis as { __tvlogFakeReadyStore?: unknown }).__tvlogFakeReadyStore = undefined;
}

console.log("the \"before\" scope (Catch up) is unchanged");
{
  repo.delete(`${LIST_ITEM_COLLECTION}/70523`);
  for (const [k, v] of [...repo.entries()]) if (k.startsWith("at.stim.tv.log/") && v.tmdbId === "70523") repo.delete(k);
  const r = await post({ tmdbId: 70523, title: "Dark", season: 2, episode: 2, watchedAt: "2025-12-01T12:00:00.000Z" });
  const b = (await r.json()) as { added?: number };
  const logs = logsOf("70523");
  check("logs everything before S2E2, never the target", r.status === 200 && b.added === 4 && logs.map((l) => `${l.season}-${l.episode}`).sort().join() === "1-1,1-2,1-3,2-1", { b, logs: logs.map((l) => `${l.season}-${l.episode}`) });
  check("exact time: each a second before the next, before the target", logs.every((l) => typeof l.watchedAt === "string" && (l.watchedAt as string) < "2025-12-01T12:00:00.000Z" && !("watchedAtPrecision" in l)));
  check("the shelf holds the backfill and the target", shelf(70523).join() === "1-1,1-2,1-3,2-1,2-2", shelf(70523));
  const item = repo.get(`${LIST_ITEM_COLLECTION}/70523`) as { listType?: string };
  check("...on the currently-watching shelf", item.listType === "currently_watching_tv_shows", item.listType);
}

console.log("the show sheet's rules (source)");
{
  const fs = await import("node:fs");
  const sheet = fs.readFileSync(new URL("../src/components/RatingSheet.tsx", import.meta.url), "utf8");
  const marking = fs.readFileSync(new URL("../src/components/ShowMarking.tsx", import.meta.url), "utf8");
  const button = fs.readFileSync(new URL("../src/components/RatingButton.tsx", import.meta.url), "utf8");
  check("show and season pages both read Log (never Rate)", /<span>\{done \? "Review" : "Log"\}<\/span>/.test(button) && /`\$\{done \? "Review" : "Log"\} \$\{name\}`/.test(button) && !/"Rate"/.test(button));
  check("the row reads Mark seasons watched", marking.includes(">Mark seasons watched<"));
  check("multi-season: Watch date; one season and seasons: Finished", /multiSeason \? "Watch date" : "Finished"/.test(sheet));
  check("one season: only a date set or changed here marks", /oneSeason\s*\?\s*finishedSet && dateTouched && showRemaining > 0/.test(sheet));
  check("one season: no Mark seasons watched row", /\{multiSeason && marking && \(\s*<ShowMarking/.test(sheet));
  check("marking through an earlier season keeps the stored finished date", /if \(plan && !plan\.toEnd\)/.test(sheet));
  check("a plan needs a chosen season and a date", /stop === null \|\| !when/.test(marking));
  check("the control shows stars only when the record has them (a review alone stays Log)", /\{initial\?\.rating \? \(/.test(button) && !/\{initial \? \(/.test(button));
  check("one season: the date row's line counts the season's remaining episodes", /const markLine = willMark > 0 \? willMark : oneSeason && plan \? plan\.episodes : 0;/.test(sheet));
  check("Save and the record follow ratingSheetSave (stars never needed)", /ratingSheetSave\(\{ stars: rating, review, dateChanged, marks, willMark, starsRemoved \}\)/.test(sheet) && /if \(!putsRecord\) \{/.test(sheet));
  check("a date counts as changed only when set or changed here", /const dateChanged = dateTouched && finishedKey !== initialFinishedKey;/.test(sheet));
  check("stars are sent only when there are some", /\.\.\.\(rating \? \{ rating \} : \{\}\)/.test(sheet));
  const slider = fs.readFileSync(new URL("../src/components/SeasonSlider.tsx", import.meta.url), "utf8");
  check("closed, a chosen season keeps its value and count line (only the slider hides)", /\{markingValueLabel\(stop, labels\)\}/.test(marking) && /\{!open && stop !== null && line && \(/.test(marking) && !/if \(!open \|\| stuck/.test(marking));
  check("numbers never move: the lens (no text) and every number share one slot per season, ending at the cell's right edge; the chosen number only changes colour", /data-season-slider-thumb\s*\/>/.test(slider) && /const slotLeft = \(stop: number\) => `max\(0px, calc\(\$\{pct\(stop\)\}% - \$\{thumbW\}\)\)`;/.test(slider) && /style=\{\{ left: slotLeft\(value\), width: thumbW \}\}/.test(slider) && /style=\{\{ left: slotLeft\(stop\), width: thumbW \}\}/.test(slider) && /chosen \? "text-black"/.test(slider));
  check("the row's value and count line use tabular numerals", /truncate tabular-nums" data-show-marking-value/.test(marking) && (marking.match(/text-xs tabular-nums text-gray-500/g) ?? []).length === 2 && /min-h-\[1\.5rem\] pt-2/.test(marking));
  check("the watched part clears the choice; a tap on the lens too; Backspace / Delete", /return raw < floor \? null : clamp\(raw\);/.test(slider) && /under === value/.test(slider) && /e\.key === "Backspace" \|\| e\.key === "Delete"/.test(slider));
  const actions = fs.readFileSync(new URL("../src/components/DatePickerActions.tsx", import.meta.url), "utf8");
  const logDialog = fs.readFileSync(new URL("../src/components/LogDialog.tsx", import.meta.url), "utf8");
  check("picker actions: Use this date (quiet text + up chevron, right) closes; secondary at the left", /Use this date\s*<ChevronDownIcon className="h-4 w-4 shrink-0 rotate-180" \/>/.test(actions) && !/bg-white/.test(actions) && /justify-between/.test(actions) && /onUse=\{\(\) => setDateOpen\(false\)\}/.test(sheet) && /onUse=\{\(\) => setDateOpen\(false\)\}/.test(logDialog));
  check("Air date names no date, and only moves the wheels (the picker stays open)", /label: "Air date"/.test(sheet) && /label: "Air date"/.test(logDialog) && !/Aired \{/.test(logDialog) && /onClick: \(\) => \{\s*setDate\(air\);\s*setFinishedSet\(true\);\s*setDateTouched\(true\);\s*\}/.test(sheet));
  check("Air date: a season's last aired, a show's chosen season's, else the show's", /const air = airDateNoon\(isSeason \? airDate : \(chosenAir \?\? marking\?\.lastAirDate\)\);/.test(sheet));
  const stars = fs.readFileSync(new URL("../src/components/Stars.tsx", import.meta.url), "utf8");
  check("zero on the stars: left of the first star is none; a tap on the lit value clears; keys reach 0", /if \(clientX < r\.left\) return 0;/.test(stars) && /clearOnUp\.current = value > 0 && next === value;/.test(stars) && /onChange\(e\.key === "Home" \? 0 : MAX_RATING\)/.test(stars) && /aria-valuemin=\{0\}/.test(stars));
  check("stars taken away always reach Save", /const starsRemoved = Boolean\(initial\?\.rating\) && rating === 0;/.test(sheet) && /ratingSheetSave\(\{ stars: rating, review, dateChanged, marks, willMark, starsRemoved \}\)/.test(sheet));
  check("a season chosen without a date: Save asks first (No watch date / N episodes won't be marked / Add date / Save rating only)", /multiSeason && chosenCount !== null && chosenCount > 0 && !markWhen/.test(sheet) && />\s*No watch date\s*</.test(sheet) && /won&apos;t be marked\./.test(sheet) && />\s*Add date\s*</.test(sheet) && /"Save rating only" : "Save review only"/.test(sheet) && /setClearKey\(\(k\) => k \+ 1\);\s*void save\(\{ skipPrompt: true \}\);/.test(sheet));
  check("Clear reads Clear rating only when there are stars", /initial\.rating \? "Clear rating" : "Clear"/.test(sheet));
}

console.log("fully watched (Review, no dates)");
{
  const fs = await import("node:fs");
  const L2 = await import("../src/lib/showLog.ts");
  const today = "2026-12-22";
  const ep = (n: number, d: string | null) => ({ episodeNumber: n, airDate: d, tmdbId: null });
  const seasons = [
    { season: 0, episodes: [ep(1, "2010-01-01")] },
    { season: 1, episodes: [ep(1, "2011-01-01"), ep(2, "2011-01-08")] },
    { season: 2, episodes: [ep(1, "2012-01-01"), ep(2, "2027-01-08"), ep(3, null)] },
  ];
  const all = new Set(["1-1", "1-2", "2-1"]);
  check("every aired regular episode logged: fully watched (specials and unaired don't count)", L2.fullyWatched(seasons, all, today));
  check("one aired episode missing: not", !L2.fullyWatched(seasons, new Set(["1-1", "2-1"]), today));
  check("nothing aired: never fully watched", !L2.fullyWatched([{ season: 1, episodes: [ep(1, "2027-01-01")] }], new Set(), today) && !L2.fullyWatched([], new Set(), today));
  check("a season alone", L2.fullyWatched([seasons[1]], new Set(["1-1", "1-2"]), today) && !L2.fullyWatched([seasons[1]], new Set(["1-1"]), today));
  check("specials only logged: not", !L2.fullyWatched(seasons, new Set(["0-1"]), today));
  const show = { seasons: [{ seasonNumber: 0, episodeCount: 1 }, { seasonNumber: 1, episodeCount: 10 }, { seasonNumber: 2, episodeCount: 8 }], lastAired: { season: 2, episode: 8 } };
  const keys = (n1: number, n2: number) => new Set([...Array.from({ length: n1 }, (_, i) => `1-${i + 1}`), ...Array.from({ length: n2 }, (_, i) => `2-${i + 1}`), "0-1"]);
  check("cheap test: fewer logged than aired skips the season reads", !L2.mayBeFullyWatched(show, keys(10, 7)) && L2.mayBeFullyWatched(show, keys(10, 8)));
  check("cheap test: nothing aired, or nothing logged: no", !L2.mayBeFullyWatched({ ...show, lastAired: null }, keys(10, 8)) && !L2.mayBeFullyWatched(show, new Set(["0-1"])));
  check("cheap test: a special aired last: check the seasons", L2.mayBeFullyWatched({ ...show, lastAired: { season: 0, episode: 2 } }, keys(1, 0)));
  const button = fs.readFileSync(new URL("../src/components/RatingButton.tsx", import.meta.url), "utf8");
  const sheet = fs.readFileSync(new URL("../src/components/RatingSheet.tsx", import.meta.url), "utf8");
  const showPage = fs.readFileSync(new URL("../src/app/show/[tmdbId]/page.tsx", import.meta.url), "utf8");
  const seasonPage = fs.readFileSync(new URL("../src/app/show/[tmdbId]/season/[season]/page.tsx", import.meta.url), "utf8");
  check("the control reads Review when fully watched (Review <name>)", /<span>\{done \? "Review" : "Log"\}<\/span>/.test(button) && /`\$\{done \? "Review" : "Log"\} \$\{name\}`/.test(button));
  check("the sheet: no date row, no marking, stored date sent back as it is", /\{!done && \(\s*<div>\s*<button/.test(sheet) && /const multiSeason = showMarking && !done && !oneSeason;/.test(sheet) && /if \(done\) \{\s*return initial\?\.finishedAt/.test(sheet));
  check("both pages pass it; the year line says Watched when fully watched", /done=\{done\}/.test(showPage) && /done=\{seasonDone\}/.test(seasonPage) && /const listState = state\.listState === "watching" && done \? "watched" : state\.listState;/.test(showPage));
}

console.log("the row's value: All seasons on the last cell");
{
  const { markingValueLabel } = await import("../src/lib/showLog.ts");
  check("last cell: All seasons", markingValueLabel(5, [1, 2, 3, 4, 5]) === "All seasons" && markingValueLabel(2, [1, 2]) === "All seasons");
  check("earlier: Up to Season N", markingValueLabel(1, [1, 2]) === "Up to Season 1" && markingValueLabel(3, [1, 2, 3, 4, 5]) === "Up to Season 3");
  check("last cell is the slider's (seasons it excludes don't count)", markingValueLabel(2, [2, 3]) === "All seasons" && markingValueLabel(1, [2, 3]) === "Up to Season 2");
}

console.log("Save without stars (ratingSheetSave)");
{
  const { ratingSheetSave } = await import("../src/lib/ratings.ts");
  const base = { stars: 0, review: "", dateChanged: false, marks: false, willMark: 0, starsRemoved: false };
  const cases: [string, Partial<typeof base>, boolean, boolean][] = [
    ["nothing set", {}, false, false],
    ["stars only", { stars: 7 }, true, true],
    ["review only, no stars", { review: "Loved it" }, true, true],
    ["a blank review is nothing", { review: "   " }, false, false],
    ["a changed date alone (nothing marked): nothing", { dateChanged: true }, false, false],
    ["a changed date with stars: the record", { dateChanged: true, stars: 6 }, true, true],
    ["a changed date with a review: the record", { dateChanged: true, review: "r" }, true, true],
    ["seasons marked (season + date), no stars: logs only", { dateChanged: true, marks: true }, true, false],
    ["one season, Finished set, no stars: marks only", { dateChanged: true, marks: true }, true, false],
    ["a season page's date marks its remaining, no stars: logs only", { dateChanged: true, willMark: 3 }, true, false],
    ["a prefilled date with remaining episodes alone: nothing", { willMark: 3 }, false, false],
    ["marking and a review: both", { marks: true, dateChanged: true, review: "r" }, true, true],
    ["marking and stars: both", { marks: true, dateChanged: true, stars: 8 }, true, true],
    ["a shelf repair (heal) alone", { marks: true }, true, false],
    ["stored stars taken to none, nothing else: Save on, record written (cleared)", { starsRemoved: true }, true, true],
    ["stored stars taken to none beside marking: the record still changes", { starsRemoved: true, marks: true, dateChanged: true }, true, true],
    ["stored stars taken to none, review kept: the record without rating", { starsRemoved: true, review: "r" }, true, true],
    ["no stars and none stored: nothing", { starsRemoved: false }, false, false],
    ["fully watched (no dates, no marking): stars save", { stars: 8 }, true, true],
    ["fully watched: a review saves", { review: "r" }, true, true],
    ["fully watched: nothing set, nothing to save", {}, false, false],
  ];
  for (const [name, over, canSave, putsRecord] of cases) {
    const got = ratingSheetSave({ ...base, ...over });
    check(`${name}: Save ${canSave ? "on" : "off"}, record ${putsRecord ? "written" : "not written"}`, got.canSave === canSave && got.putsRecord === putsRecord, got);
  }
}

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall show-log checks passed");
