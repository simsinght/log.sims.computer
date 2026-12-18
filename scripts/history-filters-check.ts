/**
 * Offline checks for /history's search and filters (src/lib/historyFilter.ts,
 * src/lib/historySearch.ts, the appview store's episodeWatchFacts and change
 * generation):
 *  - the URL form: parsing (bounds, junk dropped, tags lowercased and
 *    de-duplicated), the canonical query string, round trips;
 *  - text matching: show title, episode title, note, tags; every word must
 *    match; case and accents ignored;
 *  - tag listing (most used first) and the tag filter (any of the chosen);
 *  - binge filtering agrees with showStats' bingeLevel, per show (Shows) and
 *    per season (Seasons, Episodes), with hand-made paces at every stage;
 *  - the Episodes walk: pages in watched order, no row twice, none missed;
 *  - the store: episodeWatchFacts holds TV episode logs only, newest first;
 *    the change generation moves on every real write and not otherwise;
 *  - caches: binge levels and watches are computed once per generation and
 *    again after a write (or after the TTL).
 * Then measures, on a synthetic 5,000-log / 154-show account in a temp
 * SQLite: reading the facts, computing every binge level (TMDB answered from
 * memory, as the warm cache does), a search, the tag list.
 * No network, no accounts. Run: node scripts/history-filters-check.ts
 * (Node >= 22.18). Exits non-zero on any failure.
 */
import "./app-loader.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// --- TMDB stub: shows 1..N with seasons 1..3 of 10 episodes, 45 min each
// (show 7: 22 min, a sitcom); show 404 doesn't exist. Counted.
let tmdbFetches = 0;
// In-flight TMDB requests (now and at most), and a delay to make them overlap.
let live = 0;
let peak = 0;
let tmdbDelayMs = 0;
const SHOW_NAMES: Record<number, string> = {
  1: "The Office",
  2: "Breaking Bad",
  3: "Pokémon",
  4: "Severance",
  5: "Slow Burn",
  7: "Short Stuff",
};
globalThis.fetch = (async (input: string | URL) => {
  tmdbFetches++;
  live++;
  peak = Math.max(peak, live);
  try {
    if (tmdbDelayMs) await new Promise((r) => setTimeout(r, tmdbDelayMs));
    return tmdbAnswer(input);
  } finally {
    live--;
  }
}) as typeof fetch;

function tmdbAnswer(input: string | URL): Response {
  const p = new URL(String(input)).pathname.replace(/^\/3/, "");
  const show = /^\/tv\/(\d+)$/.exec(p);
  const season = /^\/tv\/(\d+)\/season\/(\d+)$/.exec(p);
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "content-type": "application/json" } });
  if (show && show[1] === "503") return new Response("down", { status: 503 });
  if (show && show[1] !== "404") {
    const id = Number(show[1]);
    return json({
      id,
      name: SHOW_NAMES[id] ?? `Show ${id}`,
      first_air_date: "2010-01-01",
      episode_run_time: [id === 7 ? 22 : 45],
      seasons: [1, 2, 3].map((n) => ({ season_number: n, episode_count: 10, name: `Season ${n}` })),
      last_episode_to_air: { season_number: 3, episode_number: 10 },
    });
  }
  if (season && season[1] !== "404") {
    const id = Number(season[1]);
    const s = Number(season[2]);
    return json({
      episodes: Array.from({ length: 10 }, (_, i) => ({
        id: id * 1000 + s * 100 + i + 1,
        episode_number: i + 1,
        name: id === 1 && s === 2 && i === 0 ? "Dinner Party" : `Episode ${i + 1}`,
        air_date: "2010-01-01",
        runtime: id === 7 ? 22 : 45,
      })),
    });
  }
  return new Response("{}", { status: 404 });
}

const F = await import("../src/lib/historyFilter.ts");
const S = await import("../src/lib/historySearch.ts");
const { showStats } = await import("../src/lib/showStats.ts");
const { statInfo, seasonListings } = await import("../src/lib/historyShows.ts");
const { getShowDetail } = await import("../src/lib/tmdb.ts");
const { openStore } = await import("../src/lib/appview/store.ts");
const { WATCH } = await import("../src/lib/appview/derive.ts");
type EpisodeWatch = import("../src/lib/watchIndex.ts").EpisodeWatch;

const params = (qs: string) => new URLSearchParams(qs);

console.log("URL form");
{
  check("empty is no filter", eq(F.parseHistoryFilter(params("")), F.NO_FILTER));
  check("nothing set is inactive", !F.isFilterActive(F.NO_FILTER));
  const f = F.parseHistoryFilter(params("q=%20%20the%20%20office%20&tag=At-Home&tag=at-home&tag=%20&tag=with-alex&binge=kindling"));
  check("q trimmed and collapsed", f.q === "the office", f.q);
  check("tags lowercased, de-duplicated, blanks dropped", eq(f.tags, ["at-home", "with-alex"]), f.tags);
  check("an old stage name is its level", eq(f.binge, [3]), f.binge);
  check("active", F.isFilterActive(f));
  check("canonical query string (levels)", F.filterQuery(f) === "q=the+office&tag=at-home&tag=with-alex&binge=3", F.filterQuery(f));
  check("round trip", eq(F.parseHistoryFilter(params(F.filterQuery(f))), f));
  check("unknown binge dropped", F.parseHistoryFilter(params("binge=inferno")).binge === null);
  const old: [string, number[]][] = [["any", [1, 2, 3, 4]], ["smoldering", [1]], ["flickering", [2]], ["kindling", [3]], ["fire", [4]]];
  for (const [b, want] of old) {
    check(`old binge=${b} still works`, eq(F.parseHistoryFilter(params(`binge=${b}`)).binge, want));
  }
  const set = (qs: string) => F.parseHistoryFilter(params(qs)).binge;
  check("a set: binge=2,3", eq(set("binge=2,3"), [2, 3]));
  check("a set, URL-encoded comma, any order, repeats dropped", eq(set("binge=3%2C1%2C3"), [1, 3]));
  check("a set across repeated params, names and numbers mixed", eq(set("binge=4&binge=smoldering"), [1, 4]));
  check("junk parts dropped, the rest kept", eq(set("binge=0,2,5,x,,kindling"), [2, 3]));
  check("nothing valid: no binge filter", set("binge=0,5,x") === null && set("binge=") === null);
  check("all four reads back as any", F.filterQuery({ q: "", tags: [], binge: [1, 2, 3, 4], genres: [], rating: null, liked: false }) === "binge=any" && eq(set("binge=1,2,3,4"), [1, 2, 3, 4]));
  check("canonical set query", F.filterQuery({ q: "", tags: [], binge: [2, 3], genres: [], rating: null, liked: false }) === "binge=2%2C3", F.filterQuery({ q: "", tags: [], binge: [2, 3], genres: [], rating: null, liked: false }));
  check("set round trip", eq(set(F.filterQuery({ q: "", tags: [], binge: [1, 4], genres: [], rating: null, liked: false })), [1, 4]));
  check("toggle on, off, to nothing", eq(F.toggleBingeLevel(null, 3), [3]) && eq(F.toggleBingeLevel([3], 1), [1, 3]) && eq(F.toggleBingeLevel([1, 3], 3), [1]) && F.toggleBingeLevel([1], 1) === null);
  check("labels", F.bingeFilterLabel([1, 2, 3, 4]) === "Binged" && F.bingeFilterLabel([2, 3]) === "Flickering, Kindling" && F.bingeFilterLabel([4]) === "Fire");
  check("q cut at Q_MAX", F.parseHistoryFilter(params(`q=${"a".repeat(500)}`)).q.length === F.Q_MAX);
  const many = Array.from({ length: 50 }, (_, i) => `tag=t${i}`).join("&");
  check("tags cut at TAGS_MAX", F.parseHistoryFilter(params(many)).tags.length === F.TAGS_MAX);
  check("an over-long tag dropped", F.parseHistoryFilter(params(`tag=${"x".repeat(700)}`)).tags.length === 0);
  const rec = F.parseHistoryFilter(F.paramsFromRecord({ q: "x", tag: ["a", "b"], binge: "fire" }));
  check("page searchParams object", eq(rec, { q: "x", tags: ["a", "b"], binge: [4], genres: [], rating: null, liked: false }), rec);
  check("normalize: case and accents", F.normalizeText("  Pokémon  ÉCOLE ") === "pokemon ecole");
  check("tokens: distinct words", eq(F.queryTokens("The  the office"), ["the", "office"]));
  const any = [1, 2, 3, 4] as const;
  check("bingeMatches: all four (any)", F.bingeMatches(1, [...any]) && F.bingeMatches(4, [...any]) && !F.bingeMatches(0, [...any]));
  check("bingeMatches: one level", F.bingeMatches(3, [3]) && !F.bingeMatches(4, [3]) && !F.bingeMatches(2, [3]));
  check("bingeMatches: a combination", F.bingeMatches(2, [2, 4]) && F.bingeMatches(4, [2, 4]) && !F.bingeMatches(3, [2, 4]) && !F.bingeMatches(0, [2, 4]));
  // Links from before the fourth level keep their picture: ?binge=kindling
  // is still the lopsided small fire (3), ?binge=fire the big one (4).
  check("old links keep their picture", eq(set("binge=kindling"), [3]) && eq(set("binge=fire"), [4]));
  check("bingeMatches: none set passes all", F.bingeMatches(0, null));
}

// --- a hand-made history ----------------------------------------------------
const DAY = 86_400_000;
const T0 = Date.parse("2025-03-01T20:00:00Z");
let seq = 0;
const rk = () => `3l${String(100000 + seq++).padStart(11, "0")}`;
function eps(tmdbId: number, season: number, n: number, overDays: number, startDay: number, extra: Partial<EpisodeWatch> = {}): EpisodeWatch[] {
  return Array.from({ length: n }, (_, i) => ({
    rkey: rk(),
    tmdbId: String(tmdbId),
    season,
    episode: i + 1,
    watchedAt: new Date(T0 + startDay * DAY + (n === 1 ? 0 : (i * overDays * DAY) / (n - 1))).toISOString(),
    ...extra,
  }));
}
const history: EpisodeWatch[] = [
  // (The stub's runtime is 45 minutes, a standard episode, except show 7's.)
  ...eps(1, 1, 10, 30, 0), // The Office S1: 10 over 30 days: no binge
  ...eps(1, 2, 9, 3, 40), // S2: 9 over 3 days: kindling (3/day)
  ...eps(2, 1, 10, 2, 60, { tags: ["with-alex"] }), // Breaking Bad S1: 10 in 2 days: fire
  ...eps(3, 1, 8, 4, 80, { tags: ["At-Home", "with-alex"] }), // Pokémon S1: 2/day: flickering
  ...eps(4, 1, 4, 10, 100, { note: "Lumon is weird; the goats!" }), // Severance: slow
  ...eps(5, 1, 3, 1, 120), // Slow Burn: 3 eps (< BINGE_MIN_EPISODES): never a binge
  ...eps(7, 1, 8, 2, 130), // Short Stuff: 22-min eps, 4/day is 1.96 standard: smoldering
  { rkey: rk(), tmdbId: "5", season: 1, episode: 9, watchedAt: "" }, // undated
];

console.log("tags");
{
  const tc = S.tagCounts(history);
  check("most used first, lowercased", eq(tc, [
    { tag: "with-alex", count: 18 },
    { tag: "at-home", count: 8 },
  ]), tc);
}

console.log("text and tag matching");
const titles = await S.loadTitles(history);
check("show titles loaded", titles.shows.get("1") === "The Office" && titles.shows.size === 6, [...titles.shows]);
check("episode titles loaded", titles.episodes.get("1:2:1") === "Dinner Party");
{
  const m = (q: string, tags: string[] = [], view: "episodes" | "shows" = "episodes") =>
    S.matchWatches(history, { q, tags, binge: null, genres: [], rating: null, liked: false }, { titles }, view);
  const shows = (ws: EpisodeWatch[]) => [...new Set(ws.map((w) => w.tmdbId))].sort();
  check("show title, any case", m("office").length === 19 && eq(shows(m("OFFICE")), ["1"]));
  check("accents ignored both ways", eq(shows(m("pokemon")), ["3"]) && eq(shows(m("Pokémon")), ["3"]));
  check("episode title", m("dinner party").length === 1 && m("dinner party")[0].season === 2);
  check("words across fields (title + episode title)", m("office dinner").length === 1);
  check("every word must match", m("office goats").length === 0);
  check("note text", m("goats").length === 4 && eq(shows(m("lumon")), ["4"]));
  check("tag text", eq(shows(m("alex")), ["2", "3"]));
  check("no match", m("zzz").length === 0);
  check("tag filter: any of the chosen", eq(shows(m("", ["at-home"])), ["3"]) && eq(shows(m("", ["at-home", "with-alex"])), ["2", "3"]));
  check("tag filter matches stored case", m("", ["at-home"]).length === 8);
  check("tag + text narrow together", eq(shows(m("breaking", ["with-alex"])), ["2"]) && m("office", ["with-alex"]).length === 0);
  check("a private note (overlaid) is searched", S.matchWatches([{ ...history[0], note: "secret dumpling" }], { q: "dumpling", tags: [], binge: null, genres: [], rating: null, liked: false }, { titles }, "episodes").length === 1);
  const all = S.watchesOfMatchedShows(history, m("dinner"));
  check("Shows rows get the whole show's watches", all.length === 19);
  const seasonAll = S.watchesOfMatchedSeasons(history, m("dinner"));
  check("Seasons rows get the whole season's watches", seasonAll.length === 9 && seasonAll.every((w) => w.season === 2));
}

console.log("binge filter agrees with showStats");
const levels = await S.computeBingeLevels(history);
{
  // Expected, straight from showStats over the same inputs the rows use.
  const ids = [...new Set(history.map((w) => w.tmdbId))];
  const pairs = [...new Set(history.map((w) => `${w.tmdbId}:${w.season}`))].map((k) => {
    const [id, s] = k.split(":").map(Number);
    return { tmdbId: id, season: s };
  });
  const airs = await seasonListings(pairs);
  for (const id of ids) {
    const ws = history.filter((w) => w.tmdbId === id);
    const detail = await getShowDetail(Number(id)).catch(() => null);
    const want = showStats(ws, statInfo(Number(id), detail, new Set(ws.map((w) => w.season)), airs)).bingeLevel;
    check(`show ${id}: level ${want}`, levels.shows.get(id) === want, levels.shows.get(id));
    for (const s of new Set(ws.map((w) => w.season))) {
      const sw = ws.filter((w) => w.season === s);
      const wantS = showStats(sw, statInfo(Number(id), detail, [s], airs, s)).bingeLevel;
      check(`show ${id} season ${s}: level ${wantS}`, levels.seasons.get(`${id}:${s}`) === wantS, levels.seasons.get(`${id}:${s}`));
    }
  }
  // And the hand-made paces land where docs/badges.md says.
  const hand: [string, number][] = [["1:1", 0], ["1:2", 3], ["2:1", 4], ["3:1", 2], ["4:1", 0], ["5:1", 0], ["7:1", 1]];
  for (const [k, lv] of hand) check(`season ${k} is stage ${lv}`, levels.seasons.get(k) === lv, levels.seasons.get(k));
  // Pooled: 19 episodes over 33 days of season spans, under one a day.
  check("The Office pooled: S2's kindling drowned by slow S1", levels.shows.get("1") === 0, levels.shows.get("1"));

  const pick = (b: string, view: "episodes" | "seasons" | "shows") =>
    [...new Set(S.matchWatches(history, { q: "", tags: [], binge: F.parseBinge([b]), genres: [], rating: null, liked: false }, { binge: levels }, view).map((w) => (view === "shows" ? w.tmdbId : `${w.tmdbId}:${w.season}`)))].sort();
  check("Shows, any", eq(pick("any", "shows"), ["2", "3", "7"]), pick("any", "shows"));
  check("Shows, smoldering", eq(pick("smoldering", "shows"), ["7"]), pick("smoldering", "shows"));
  check("Shows, flickering", eq(pick("flickering", "shows"), ["3"]), pick("flickering", "shows"));
  check("Shows, kindling (none: The Office pools down)", eq(pick("kindling", "shows"), []));
  check("Shows, fire", eq(pick("fire", "shows"), ["2"]));
  check("Seasons, kindling", eq(pick("kindling", "seasons"), ["1:2"]));
  check("Seasons, flickering", eq(pick("flickering", "seasons"), ["3:1"]));
  check("Seasons, any", eq(pick("any", "seasons"), ["1:2", "2:1", "3:1", "7:1"]));
  check("one whole-history computation serves every combination (levels keyed by account + generation, never by the filter)", /filter\.binge \? bingeLevelsFor\(did, key, watches\) : undefined/.test(fs.readFileSync("src/lib/appview/readers.ts", "utf8")));
  check("Seasons, a combination (flickering + kindling) is the union", eq(pick("2,3", "seasons"), ["1:2", "3:1"]), pick("2,3", "seasons"));
  check("Shows, a combination (smoldering + fire)", eq(pick("1,4", "shows"), ["2", "7"]), pick("1,4", "shows"));
  check("Episodes use the season's level", S.matchWatches(history, { q: "", tags: [], binge: [3], genres: [], rating: null, liked: false }, { binge: levels }, "episodes").length === 9);
  check("binge + text", eq([...new Set(S.matchWatches(history, { q: "office", tags: [], binge: [1, 2, 3, 4], genres: [], rating: null, liked: false }, { titles, binge: levels }, "seasons").map((w) => w.season))], [2]));
}

console.log("Episodes walk");
{
  const matched = S.matchWatches(history, { q: "", tags: ["with-alex"], binge: null, genres: [], rating: null, liked: false }, {}, "episodes");
  const seen: string[] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const p = S.filteredEpisodesPage(matched, 5, cursor);
    seen.push(...p.watches.map((w) => w.rkey));
    if (p.cursor) check(`cursor ${pages} valid`, S.isValidFilteredCursor(p.cursor), p.cursor);
    cursor = p.cursor;
    pages++;
  } while (cursor && pages < 20);
  check("every match once", seen.length === 18 && new Set(seen).size === 18, seen.length);
  check("4 pages of 5", pages === 4, pages);
  const times = seen.map((r) => Date.parse(history.find((w) => w.rkey === r)!.watchedAt));
  check("newest first", times.every((t, i) => i === 0 || times[i - 1] >= t));
  const undated = S.filteredEpisodesPage(history, 100).watches;
  check("undated last", undated[undated.length - 1].watchedAt === "");
  check("bad cursors refused", !S.isValidFilteredCursor("ix:123:abc") && !S.isValidFilteredCursor("abc") && S.isValidFilteredCursor("0:3labc"));
  const rec = S.asWatchRecord("did:plc:x", history[0]);
  check("row record", rec.uri === `at://did:plc:x/${WATCH}/${history[0].rkey}` && rec.season === 1 && rec.episode === 1);
}

console.log("store: facts and change generation");
{
  const s = openStore(":memory:");
  const D = "did:plc:historyfilters";
  const g0 = s.changeGeneration(D);
  check("starts at 0", g0 === 0);
  const rec = { tmdbId: "1", mediaType: "tv", season: 1, episode: 1, watchedAt: "2025-01-02T03:04:05Z", tags: ["a", "B"], note: "hi", createdAt: "2025-01-02T03:04:05Z" };
  s.applyUpsert(D, WATCH, "3aaa", "c1", "repo", rec);
  check("insert bumps", s.changeGeneration(D) === 1);
  s.applyUpsert(D, WATCH, "3aaa", "c1", "repo", rec);
  check("unchanged doesn't", s.changeGeneration(D) === 1);
  s.applyUpsert(D, WATCH, "3aaa", "c2", "repo", { ...rec, note: "edited" });
  check("update bumps", s.changeGeneration(D) === 2);
  s.applyUpsert(D, WATCH, "3bbb", "c3", "repo", { ...rec, episode: 2, watchedAt: "2025-02-01T00:00:00Z", tags: [], note: undefined });
  s.applyUpsert(D, WATCH, "3ccc", "c4", "repo", { ...rec, episode: 3, watchedAt: undefined });
  s.applyUpsert(D, WATCH, "3mmm", "c5", "repo", { tmdbId: "603", mediaType: "movie", watchedAt: "2025-03-01T00:00:00Z", createdAt: "2025-03-01T00:00:00Z" });
  s.applyUpsert(D, WATCH, "3nnn", "c6", "repo", { tmdbId: "1", mediaType: "tv", watchedAt: "2025-03-01T00:00:00Z", createdAt: "2025-03-01T00:00:00Z" });
  const facts = s.episodeWatchFacts(D);
  check("TV episode logs only", eq(facts.map((f) => f.rkey), ["3bbb", "3aaa", "3ccc"]), facts.map((f) => f.rkey));
  check("tags and note carried", eq(facts[1].tags, ["a", "B"]) && facts[1].note === "edited");
  check("undated has no time", facts[2].watchedAt === "" && facts[2].watchedAtPrecision === null);
  check("other accounts unaffected", s.changeGeneration("did:plc:other") === 0);
  const before = s.changeGeneration(D);
  s.applyDelete(D, WATCH, "3bbb");
  check("delete bumps", s.changeGeneration(D) === before + 1);
  s.applyDelete(D, WATCH, "3bbb");
  check("deleting nothing doesn't", s.changeGeneration(D) === before + 1);
  s.close();
}

console.log("caches");
{
  S.clearHistorySearchCache();
  const D = "did:plc:cache";
  let reads = 0;
  const read = () => (reads++, history);
  S.cachedWatches(D, "g1", read);
  S.cachedWatches(D, "g1", read);
  check("watches read once per generation", reads === 1);
  S.cachedWatches(D, "g2", read);
  check("read again after a write", reads === 2);
  const a = S.bingeLevelsFor(D, "g2", history);
  const b = S.bingeLevelsFor(D, "g2", history);
  check("binge levels computed once per generation", a === b);
  const c = S.bingeLevelsFor(D, "g3", history);
  check("recomputed after a write", c !== b);
  const d = S.bingeLevelsFor(D, "g3", history, Date.now() + 11 * 60_000);
  check("recomputed after the TTL", d !== c);
  check("no key (watch-index path): never cached", S.bingeLevelsFor(D, null, history) !== S.bingeLevelsFor(D, null, history));
  check("cached result is right", eq([...(await a).shows], [...levels.shows]));
  await Promise.all([c, d]);
  check("complete when TMDB answered", (await a).complete);
  const gone = [...history, { rkey: rk(), tmdbId: "404", season: 1, episode: 1, watchedAt: "" }];
  check("a show TMDB doesn't know still completes", (await S.computeBingeLevels(gone)).complete);
  const down = [...history, { rkey: rk(), tmdbId: "503", season: 1, episode: 1, watchedAt: "" }];
  const e1 = S.bingeLevelsFor(D, "g9", down);
  check("a failed TMDB lookup: incomplete", (await e1).complete === false);
  await new Promise((r) => setTimeout(r, 0));
  const e2 = S.bingeLevelsFor(D, "g9", down);
  check("... and not kept", e2 !== e1);
  await e2;
}

console.log("guests and fan-out");
{
  // A guest with no TMDB lookups left: every lookup that asks is refused.
  let asked = 0;
  (globalThis as { __tvlogGuestLookup?: () => boolean }).__tvlogGuestLookup = () => (asked++, false);
  const { MAX_IN_FLIGHT } = await import("../src/lib/historyLookups.ts");
  // Shows TMDB hasn't been asked about yet in this process (cold), 40 of
  // them with 3 seasons each: 40 details + 120 listings.
  const cold: EpisodeWatch[] = [];
  for (let id = 3001; id <= 3040; id++) for (const se of [1, 2, 3]) cold.push(...eps(id, se, 5, 2, id - 3000));
  tmdbDelayMs = 5;
  peak = 0;
  const f0 = tmdbFetches;
  const [lv, ti] = await Promise.all([S.computeBingeLevels(cold), S.loadTitles(cold)]);
  tmdbDelayMs = 0;
  check("binge levels for a guest out of lookups: complete", lv.complete && lv.shows.size === 40 && lv.seasons.size === 120);
  check("search titles for a guest out of lookups: all there", ti.shows.size === 40 && ti.episodes.size === 1200, [ti.shows.size, ti.episodes.size]);
  check("the guest's allowance was never asked", asked === 0, asked);
  check("each lookup fetched once (in-flight joins, then cache)", tmdbFetches - f0 === 160, tmdbFetches - f0);
  check(`never more than ${MAX_IN_FLIGHT} in flight at once`, peak <= MAX_IN_FLIGHT && peak > 1, peak);
  const pairs = [{ tmdbId: 3101, season: 1 }, { tmdbId: 3101, season: 2 }];
  const listings = await seasonListings(pairs);
  check("Shows/Seasons pages' season listings: shared too", listings.size === 2 && asked === 0, [listings.size, asked]);
  // The hook works: a lookup the viewer asked for still asks (and is refused).
  const own = await getShowDetail(3999).then(() => "ok", (e: { status?: number }) => e.status);
  check("a viewer's own lookup still spends the allowance", own === 429 && asked === 1, [own, asked]);
  delete (globalThis as { __tvlogGuestLookup?: unknown }).__tvlogGuestLookup;
}

console.log("measure: 5,000 logs over 154 shows");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hf-"));
  const s = openStore(path.join(dir, "appview.sqlite"));
  const D = "did:plc:big";
  // 154 shows; each watched in 1-3 seasons of up to 10 episodes at a varied
  // pace, plus rewatches, until 5,000 logs.
  let n = 0;
  let t = Date.parse("2015-01-01T20:00:00Z");
  outer: for (let round = 0; round < 10; round++) {
    for (let id = 1001; id < 1001 + 154; id++) {
      const seasons = 1 + (id % 3);
      for (let se = 1; se <= seasons; se++) {
        const pace = ((id + se) % 5) + 0.2; // days between episodes
        for (let ep = 1; ep <= 10; ep++) {
          if (n >= 5000) break outer;
          t += pace * DAY * 0.3;
          s.applyUpsert(D, WATCH, `3x${String(n).padStart(11, "0")}`, `c${n}`, "repo", {
            tmdbId: String(id), mediaType: "tv", season: se, episode: ep,
            watchedAt: new Date(t).toISOString(), createdAt: new Date(t).toISOString(),
            rewatch: round > 0,
            ...(n % 37 === 0 ? { note: `note ${n} about something` } : {}),
            ...(n % 11 === 0 ? { tags: [`tag${n % 7}`] } : {}),
          });
          n++;
        }
      }
    }
  }
  const time = async <T>(label: string, fn: () => T | Promise<T>, runs = 5): Promise<T> => {
    let out!: T;
    const ms: number[] = [];
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      out = await fn();
      ms.push(performance.now() - t0);
    }
    ms.sort((x, y) => x - y);
    console.log(`  ..   ${label}: ${ms[0].toFixed(1)}-${ms[ms.length - 1].toFixed(1)} ms over ${runs} runs (median ${ms[Math.floor(ms.length / 2)].toFixed(1)})`);
    return out;
  };
  const facts = await time("episodeWatchFacts (5,000 rows)", () => s.episodeWatchFacts(D));
  check("5,000 facts", facts.length === 5000, facts.length);
  const ws: EpisodeWatch[] = facts.map((r) => ({ rkey: r.rkey, tmdbId: r.tmdbId, season: r.season, episode: r.episode, watchedAt: r.watchedAt, ...(r.note ? { note: r.note } : {}), ...(r.tags.length ? { tags: r.tags } : {}) }));
  const f0 = tmdbFetches;
  const t0 = performance.now();
  const lv = await S.computeBingeLevels(ws);
  console.log(`  ..   computeBingeLevels, TMDB cold (stub answers instantly; ${tmdbFetches - f0} TMDB requests): ${(performance.now() - t0).toFixed(1)} ms`);
  await time("computeBingeLevels, TMDB warm (every show + season)", () => S.computeBingeLevels(ws));
  const seasonsWatched = new Set(ws.map((w) => `${w.tmdbId}:${w.season}`)).size;
  check(`154 shows, ${seasonsWatched} seasons levelled`, lv.shows.size === 154 && lv.seasons.size === seasonsWatched, [lv.shows.size, lv.seasons.size]);
  const ti = await time("loadTitles, warm", () => S.loadTitles(ws));
  await time("matchWatches, search 'show 1010'", () => S.matchWatches(ws, { q: "show 1010", tags: [], binge: null, genres: [], rating: null, liked: false }, { titles: ti }, "episodes"));
  await time("matchWatches, binge=any on Shows", () => S.matchWatches(ws, { q: "", tags: [], binge: [1, 2, 3, 4], genres: [], rating: null, liked: false }, { binge: lv }, "shows"));
  await time("tagCounts", () => S.tagCounts(ws));
  const counts = [0, 1, 2, 3].map((l) => [...lv.seasons.values()].filter((x) => x === l).length);
  console.log(`  ..   season levels 0/1/2/3: ${counts.join("/")}`);
  s.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("rating filter");
{
  const p = (q: string) => F.parseHistoryFilter(new URLSearchParams(q)).rating;
  check("?rating=8, ?rating=rated, invalid dropped", p("rating=8") === 8 && p("rating=rated") === "rated" && p("rating=0") === null && p("rating=11") === null && p("rating=7.5") === null && p("rating=x") === null && p("") === null);
  check("round trip and active", F.filterQuery({ ...F.NO_FILTER, rating: 8 }) === "rating=8" && F.filterQuery({ ...F.NO_FILTER, rating: "rated" }) === "rating=rated" && F.isFilterActive({ ...F.NO_FILTER, rating: 6 }));
  check("labels", F.ratingFilterLabel(8) === "4 stars and up" && F.ratingFilterLabel(7) === "3.5 stars and up" && F.ratingFilterLabel(2) === "1 star and up" && F.ratingFilterLabel("rated") === "Rated");
  // Show 1: rated 4 stars as a show, its season 2 rated 2 stars; show 2 unrated.
  const ratings = new Map([["1", 8], ["1-s2", 4]]);
  const ws = history.filter((w) => w.tmdbId === "1" || w.tmdbId === "2");
  const rows = (view: "seasons" | "shows" | "episodes", r: number | "rated", tags: string[] = []) =>
    [...new Set(S.matchWatches(ws, { ...F.NO_FILTER, tags, rating: r }, { ratings }, view).map((w) => (view === "shows" ? w.tmdbId : `${w.tmdbId}:${w.season}`)))].sort();
  check("Seasons: only a season rated itself (no inheritance from the show)", eq(rows("seasons", "rated"), ["1:2"]) && eq(rows("seasons", 4), ["1:2"]) && rows("seasons", 6).length === 0, rows("seasons", "rated"));
  check("Shows: only a show rated itself (a rated season doesn't make its show match)", eq(rows("shows", 8), ["1"]) && rows("shows", 10).length === 0);
  check("Episodes: never (episodes have no ratings)", rows("episodes", "rated").length === 0);
  check("ANDed with tags", rows("shows", "rated", ["no-such-tag"]).length === 0);
  check("without the ratings (not indexed) nothing passes", S.matchWatches(ws, { ...F.NO_FILTER, rating: "rated" }, {}, "seasons").length === 0);
}

console.log("liked filter");
{
  const p = (q: string) => F.parseHistoryFilter(new URLSearchParams(q)).liked;
  check("?liked=1 only", p("liked=1") && !p("liked=0") && !p("liked=yes") && !p(""));
  check("round trip, active, canonical order", F.filterQuery({ ...F.NO_FILTER, liked: true, rating: 8 }) === "liked=1&rating=8" && F.isFilterActive({ ...F.NO_FILTER, liked: true }));
  const ws = history.filter((w) => w.tmdbId === "1" || w.tmdbId === "2");
  const e = ws.find((w) => w.tmdbId === "1" && w.season === 2)!;
  // Favorites: show 2; show 1's season 2; one episode of show 1.
  const favorites = new Set(["2", "1-s2", `1-s${e.season}e${e.episode}`]);
  const ratings = new Map([["1-s2", 8]]);
  const keys = (view: "seasons" | "shows" | "episodes", extra: Partial<typeof F.NO_FILTER> = {}) =>
    [...new Set(S.matchWatches(ws, { ...F.NO_FILTER, liked: true, ...extra }, { favorites, ratings }, view).map((w) => (view === "shows" ? w.tmdbId : view === "seasons" ? `${w.tmdbId}:${w.season}` : `${w.tmdbId}:${w.season}:${w.episode}`)))].sort();
  check("Shows: only a favorited show (a favorite season doesn't make its show liked)", eq(keys("shows"), ["2"]));
  check("Seasons: only a favorited season", eq(keys("seasons"), ["1:2"]));
  check("Episodes: only a favorited episode (no switch needed)", eq(keys("episodes"), [`1:${e.season}:${e.episode}`]));
  check("ANDed with the rating", eq(keys("seasons", { rating: 8 }), ["1:2"]) && keys("shows", { rating: "rated" }).length === 0);
  check("without the favorites (not indexed) nothing passes", S.matchWatches(ws, { ...F.NO_FILTER, liked: true }, {}, "shows").length === 0);
}

console.log(failures === 0 ? "\nall history-filters checks passed" : `\n${failures} history-filters check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
