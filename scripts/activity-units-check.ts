/**
 * /activity's units (src/lib/friends/feed.ts activityUnits, finishedInRun,
 * finishedText, runOrder, showDone, seasonSpans, runLabel, friendsWhat):
 * one person's run of one show is one unit, every log its own card; a run
 * holding the FINAL episode of a finished-airing season (or of an ended
 * show) finished it, and when the person's progress is known (their shelf)
 * only if they have watched all of it. The unit says it once ("Finished
 * Season 2", "Finished", "5 episodes"); the home card says the same.
 * Made-up data only. Run with `node scripts/activity-units-check.ts`.
 */
import {
  activityUnits,
  finishedInRun,
  finishedSeasonEpisodes,
  finishedText,
  friendsWhat,
  mergeRowCards,
  runLabel,
  runOrder,
  seasonSpans,
  showDone,
  type ActivityUnit,
  type FoldItem,
  type RowLogCard,
  type ShowDone,
  unitLine,
  favoriteLabel,
  favoriteCount,
  cardHeart,
  mergeFavorites,
  unitBingeLevel,
  cardBinge,
  cardWhat,
  collapseFriendsItems,
} from "../src/lib/friends/feed.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const TODAY = "2026-12-20";
const SHOW = 101;
const OTHER = 202;
type It = FoldItem & { notes: string[] };
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const done = (seasons: [number, number][], ended = false): ShowDone => ({ ended, seasons });

let n = 0;
let clock = 1_000_000;
function log(season: number, episode: number, o: Partial<It> = {}): It {
  return { kind: "log", key: `k${n++}`, createdMs: clock--, tmdbId: SHOW, season, episode, showDone: null, notes: [], ...o };
}
/** Newest first: episodes hi..lo of a season. */
function logs(season: number, hi: number, lo: number, o: Partial<It> = {}): It[] {
  return range(lo, hi).reverse().map((e) => log(season, e, o));
}
/** "[text] S1E2 S1E1" per run, the kind for other items. */
function shape(units: ActivityUnit<It>[]): string[] {
  return units.map((u) =>
    u.type === "events" ? `${u.kind} x${u.items.length}` : `[${u.text}] ${u.logs.map((l) => `${l.tmdbId === OTHER ? "B " : ""}S${l.season}E${l.episode}`).join(" ")}`,
  );
}
const one = (items: It[], w: "a" | "b" = "a") => shape(activityUnits(items, w));
const text = (items: It[], w: "a" | "b" = "a") => {
  const u = activityUnits(items, w)[0];
  return u.type === "run" ? u.text : u.kind;
};
function shuffled<T>(xs: T[], seed0 = 7): T[] {
  const a = [...xs];
  let seed = seed0;
  for (let i = a.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    const j = seed % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

console.log("finished seasons and ended shows (TMDB data)");
{
  const eps = (k: number, last = "2026-11-01") => range(1, k).map((e) => ({ episodeNumber: e, airDate: e === k ? last : "2026-10-01" }));
  check("all aired, nothing next: finished", eq(finishedSeasonEpisodes(2, eps(8), null, TODAY), range(1, 8)));
  check("next episode in this season: still airing", finishedSeasonEpisodes(2, eps(8), { season: 2 }, TODAY) === null);
  check("an episode dated after today: still airing", finishedSeasonEpisodes(2, eps(8, "2026-12-27"), null, TODAY) === null);
  check("specials never count", finishedSeasonEpisodes(0, eps(5), null, TODAY) === null);
  const ended = {
    status: "Ended",
    nextToAir: null,
    lastAired: { season: 3, episode: 6 },
    seasons: [
      { seasonNumber: 0, episodeCount: 4 },
      { seasonNumber: 1, episodeCount: 8 },
      { seasonNumber: 2, episodeCount: 8 },
      { seasonNumber: 3, episodeCount: 6 },
    ],
  };
  check("ended show: all regular seasons, ended", eq(showDone(ended, new Map(), TODAY), done([[1, 8], [2, 8], [3, 6]], true)));
  check("canceled counts as ended", showDone({ ...ended, status: "Canceled" }, new Map(), TODAY)?.ended === true);
  const running = { ...ended, status: "Returning Series", nextToAir: { season: 4 }, seasons: [...ended.seasons, { seasonNumber: 4, episodeCount: 10 }] };
  check("returning, next in S4: S1–3 finished, not ended", eq(showDone(running, new Map(), TODAY), done([[1, 8], [2, 8], [3, 6]], false)));
}

console.log("the finishing rule (finale in the run)");
{
  const d = done([[1, 8], [2, 8]]);
  check("finale only (S2E8): Season 2 finished", eq(finishedInRun([log(2, 8)], d, null), { show: false, seasons: [2] }));
  check("last 2 episodes (S2E7–E8): Season 2 finished", eq(finishedInRun(logs(2, 8, 7), d, null), { show: false, seasons: [2] }));
  check("finale + all: Season 2 finished", eq(finishedInRun(logs(2, 8, 1), d, null), { show: false, seasons: [2] }));
  check("no finale (S2E1–E7): nothing finished", eq(finishedInRun(logs(2, 7, 1), d, null), { show: false, seasons: [] }));
  const airing = done([[1, 8]]);
  check("finale of a season still airing (not in done): nothing", eq(finishedInRun([log(2, 8)], airing, null), { show: false, seasons: [] }));
  check("no TMDB data: nothing", eq(finishedInRun([log(2, 8)], null, null), { show: false, seasons: [] }));
  const ended = done([[1, 8], [2, 6]], true);
  check("ended show, its last finale: Finished", eq(finishedInRun([log(2, 6)], ended, null), { show: true, seasons: [2] }));
  check("ended show, an earlier season's finale: that season only", eq(finishedInRun([log(1, 8)], ended, null), { show: false, seasons: [1] }));
  check("several seasons in one run: [1, 2, 3]", eq(finishedInRun([log(3, 4), log(2, 4), log(1, 4)], done([[1, 4], [2, 4], [3, 4], [4, 4]]), null).seasons, [1, 2, 3]));
  check("specials never finish anything", eq(finishedInRun([log(0, 4)], done([[1, 4]]), null), { show: false, seasons: [] }));
  // Known progress (the person's shelf): only seasons they watched all of.
  check("progress known, season complete: finished", eq(finishedInRun([log(2, 8)], d, [1, 2]), { show: false, seasons: [2] }));
  check("progress known, season incomplete: finale alone isn't enough", eq(finishedInRun([log(2, 8)], d, [1]), { show: false, seasons: [] }));
  check("progress known, show incomplete: not Finished", finishedInRun([log(2, 6)], ended, [2]).show === false);
  check("progress known, show complete: Finished", finishedInRun([log(2, 6)], ended, [1, 2]).show === true);
}

console.log("wording: said once per unit");
{
  check("wording a: Finished Season 2", finishedText({ show: false, seasons: [2] }, "a") === "Finished Season 2");
  check("wording b: Season 2 finished", finishedText({ show: false, seasons: [2] }, "b") === "Season 2 finished");
  check("a range: Finished Seasons 1–3", finishedText({ show: false, seasons: [3, 1, 2] }) === "Finished Seasons 1–3");
  check("apart: Finished Seasons 1 and 3", finishedText({ show: false, seasons: [1, 3] }) === "Finished Seasons 1 and 3");
  check("mixed: Finished Seasons 1–3 and 5", finishedText({ show: false, seasons: [1, 2, 3, 5] }) === "Finished Seasons 1–3 and 5");
  check("the show: Finished (either wording)", finishedText({ show: true, seasons: [1, 2] }, "a") === "Finished" && finishedText({ show: true, seasons: [1] }, "b") === "Finished");
  check("nothing: null", finishedText({ show: false, seasons: [] }) === null);
  const u = activityUnits(logs(1, 5, 1, { showDone: done([[1, 5]], true) }))[0];
  check("a unit's text is the only place it is said (no card text)", u.type === "run" && u.text === "Finished · 5 episodes" && u.logs.length === 5);
}

console.log("the unit line");
{
  const none = { show: false, seasons: [] as number[] };
  const eps = (n: number) => Array.from({ length: n }, (_, i) => ({ season: 4, episode: n - i, episodeTitle: `E${n - i}` }));
  check("finished season: Finished Season 4 · 6 episodes", unitLine({ show: false, seasons: [4] }, eps(6)) === "Finished Season 4 · 6 episodes");
  check("wording b: Season 4 finished · 6 episodes", unitLine({ show: false, seasons: [4] }, eps(6), "b") === "Season 4 finished · 6 episodes");
  check("finished show: Finished · 5 episodes", unitLine({ show: true, seasons: [1] }, eps(5)) === "Finished · 5 episodes");
  check("several seasons: Finished Seasons 1–2 · 11 episodes", unitLine({ show: false, seasons: [1, 2] }, eps(11)) === "Finished Seasons 1–2 · 11 episodes");
  check("unfinished: 5 episodes", unitLine(none, eps(5)) === "5 episodes");
  check("exactly 2: 2 episodes", unitLine(none, eps(2)) === "2 episodes");
  check("a lone show finale: Finished · 1 episode", unitLine({ show: true, seasons: [5] }, eps(1)) === "Finished · 1 episode");
  check("a lone season finale: Finished Season 5 · 1 episode", unitLine({ show: false, seasons: [5] }, eps(1)) === "Finished Season 5 · 1 episode");
  check("a lone season finale, wording b", unitLine({ show: false, seasons: [5] }, eps(1), "b") === "Season 5 finished · 1 episode");
  check("a single episode: 1 episode (the card says which)", unitLine(none, eps(1)) === "1 episode");
  check("the count is the run's logs, not the season's total", unitLine({ show: false, seasons: [4] }, eps(2)) === "Finished Season 4 · 2 episodes");
}

console.log("units: one per run, every log its own card");
{
  check("a single log: 1 episode", eq(one([log(1, 4)]), ["[1 episode] S1E4"]));
  check("a single finale ending the show: Finished, one card", eq(one([log(1, 5, { showDone: done([[1, 5]], true) })]), ["[Finished · 1 episode] S1E5"]));
  check("2 logs", eq(one(logs(1, 2, 1)), ["[2 episodes] S1E2 S1E1"]));
  const eleven = activityUnits([...logs(2, 7, 1), ...logs(1, 9, 6)].map((l) => ({ ...l, showDone: done([[1, 9], [2, 7]]) })))[0];
  check("11 logs with S1 and S2 finales: Finished Seasons 1–2, 11 cards", eleven.type === "run" && eleven.text === "Finished Seasons 1–2 · 11 episodes" && eleven.logs.length === 11);
  const thirty = activityUnits([...logs(2, 15, 1), ...logs(1, 15, 1)])[0];
  check("30 logs: one unit, 30 cards, newest first", thirty.type === "run" && thirty.logs.length === 30 && thirty.logs[0].episode === 15 && thirty.logs[0].season === 2);
  check("the last 2 of a finished season", eq(one(logs(3, 10, 9, { showDone: done([[3, 10]]) })), ["[Finished Season 3 · 2 episodes] S3E10 S3E9"]));
  check("wording b in a unit", text(logs(3, 10, 9, { showDone: done([[3, 10]]) }), "b") === "Season 3 finished · 2 episodes");
  const three = logs(1, 3, 1);
  check("the unit's key is its newest log's", activityUnits(three)[0].key === three[0].key);
  check("progress on the items counts", text(logs(2, 8, 7, { showDone: done([[2, 8]]), personDone: [] })) === "2 episodes");
}

console.log("order independence and duplicates");
{
  const t = 5_000;
  const set = [...logs(3, 4, 1), ...logs(2, 4, 1), log(1, 4)].map((l) => ({ ...l, createdMs: t, showDone: done([[1, 4], [2, 4], [3, 4], [4, 4]]) }));
  const base = one(set);
  check("a bulk mark: later season / episode first", base[0].startsWith("[Finished Seasons 1–3 · 9 episodes] S3E4 S3E3"), base);
  for (const seed of [3, 11, 29]) check(`shuffled (seed ${seed}): the same unit`, eq(one(shuffled(set, seed)), base));
  check("runOrder is a sort, not the input order", eq(runOrder([...set].reverse()).map((l) => l.key), runOrder(set).map((l) => l.key)));
  check("an episode logged twice: two cards, still finished", eq(one([log(1, 3, { showDone: done([[1, 3]]) }), log(1, 3, { showDone: done([[1, 3]]) })]), ["[Finished Season 1 · 2 episodes] S1E3 S1E3"]));
}

console.log("run boundaries and other items");
{
  const split = [...logs(1, 3, 2), log(1, 1, { tmdbId: OTHER }), log(1, 1)];
  check("another show in between: still one unit for the show", eq(one(split), ["[3 episodes] S1E3 S1E2 S1E1", "[1 episode] B S1E1"]));
  const fav: It = { kind: "favorite", key: "fav1", notes: [] };
  check("a favorite (of nothing here) among the logs: its own unit, the run stays whole", eq(one([...logs(1, 9, 8), { ...fav, createdMs: clock }, ...logs(1, 7, 6)]), ["[4 episodes] S1E9 S1E8 S1E7 S1E6", "favorite x1"]));
  const f = (k: string, kind = "favorite"): It => ({ kind, key: k, notes: [] });
  check("3 favorites in a row: one unit", eq(one([f("a"), f("b"), f("c")]), ["favorite x3"]));
  check("2 Watchlist adds in a row: one unit", eq(one([f("w1", "watchlist"), f("w2", "watchlist")]), ["watchlist x2"]));
  check("favorites, then Watchlist adds: two units", eq(one([f("a"), f("b"), f("w1", "watchlist"), f("w2", "watchlist")]), ["favorite x2", "watchlist x2"]));
  check("a log between favorites doesn't split them", eq(one([f("a"), log(1, 1), f("b")]), ["[1 episode] S1E1", "favorite x2"]));
  check("a Watchlist add between favorites does", eq(one([f("a"), f("w", "watchlist"), f("b")]), ["favorite x1", "watchlist x1", "favorite x1"]));
  check("the group's key is its first item's", (() => { const u = activityUnits([f("a"), f("b")])[0]; return u.type === "events" && u.key === "a"; })());
  const noted = logs(1, 5, 1);
  noted[1].notes = ["a"];
  noted[4].notes = ["b"];
  const nu = activityUnits(noted)[0];
  check("notes stay with their logs (listed under the unit)", nu.type === "run" && nu.logs.flatMap((l) => l.notes).length === 2);
  check("seasonSpans: 1,2,3,5 → [1,3],[5,5]", eq(seasonSpans([5, 1, 3, 2]), [[1, 3], [5, 5]]));
}

console.log("a favorite next to a run of its show");
{
  type Sub = { tmdbId: number; season: number | null; episode: number | null };
  const fav = (k: string, subjects: Sub[]): It => ({ kind: "favorite", key: k, notes: [], subjects });
  const showFav = (k: string, id = SHOW) => fav(k, [{ tmdbId: id, season: null, episode: null }]);
  const run = () => logs(1, 5, 1, { showDone: done([[1, 5]], true) });
  const runOf = (u: ActivityUnit<It>[]) => u.find((x) => x.type === "run") as Extract<ActivityUnit<It>, { type: "run" }>;
  const w1 = activityUnits([...run(), showFav("f1")]);
  check("watch then favorite: one unit", w1.length === 1 && runOf(w1).favorite?.show === true && eq(runOf(w1).absorbed, ["f1"]));
  check("...its line: Finished · 5 episodes · favorited", runOf(w1).text === "Finished · 5 episodes" && favoriteLabel(runOf(w1).favorite, runOf(w1).logs) === "favorited");
  const w2 = activityUnits([showFav("f1"), ...run()]);
  check("favorite then watch: one unit, the run's key", w2.length === 1 && w2[0].type === "run" && runOf(w2).favorite?.show === true);
  const w3 = activityUnits([...run(), showFav("a", OTHER), showFav("b"), showFav("c", 303)]);
  check("a favorite inside a group of three: pulled out, the other two stay grouped", w3.length === 2 && w3[1].type === "events" && w3[1].items.length === 2 && runOf(w3).favorite?.show === true && w3[1].key === "a");
  const w4 = activityUnits([...run(), showFav("x", OTHER), ...logs(2, 1, 1, { tmdbId: 404 }), showFav("f1")]);
  check("a unit in between: the favorite still joins its show's unit (one unit per show a day)", w4.length === 3 && runOf(w4).favorite?.show === true && w4.some((u) => u.type === "events" && u.items.length === 1 && u.key === "x"));
  const other = activityUnits(run());
  const otherFav = activityUnits([showFav("f1")]);
  check("different person or day (separate stretches): no merge", other.length === 1 && otherFav.length === 1 && runOf(other).favorite === null);
  const multi = fav("m", [{ tmdbId: SHOW, season: null, episode: null }, { tmdbId: OTHER, season: null, episode: null }]);
  const w5 = activityUnits([...run(), multi]);
  check("an item with several subjects: only the matching one moves", w5.length === 2 && w5[1].type === "events" && w5[1].items[0].subjects?.length === 1 && runOf(w5).absorbed.length === 0);
  const w6 = activityUnits([...run(), fav("e", [{ tmdbId: SHOW, season: 1, episode: 3 }])]);
  check("an episode favorite inside the run: on that card, no label", w6.length === 1 && eq(runOf(w6).favorite?.episodes, ["1:3"]) && favoriteLabel(runOf(w6).favorite, runOf(w6).logs) === null);
  const w7 = activityUnits([...run(), fav("e", [{ tmdbId: SHOW, season: 2, episode: 3 }])]);
  check("an episode favorite not in the run: stays its own unit", w7.length === 2);
  const two = [...logs(2, 2, 1), ...logs(1, 2, 1)];
  const w8 = activityUnits([...two, fav("s", [{ tmdbId: SHOW, season: 2, episode: null }])]);
  check("a season favorite, run covers more: favorited Season 2", w8.length === 1 && favoriteLabel(runOf(w8).favorite, runOf(w8).logs) === "favorited Season 2");
  const w9 = activityUnits([...logs(2, 2, 1), fav("s", [{ tmdbId: SHOW, season: 2, episode: null }])]);
  check("a season favorite, run is only that season: favorited", favoriteLabel(runOf(w9).favorite, runOf(w9).logs) === "favorited");
  const w10 = activityUnits([...logs(2, 2, 1), fav("s", [{ tmdbId: SHOW, season: 3, episode: null }])]);
  check("a season favorite of a season not in the run: no merge", w10.length === 2);
  const wl = activityUnits([...run(), { kind: "watchlist", key: "w", notes: [], subjects: [{ tmdbId: SHOW, season: null, episode: null }] }]);
  check("a Watchlist add of the show: not merged", wl.length === 2);
  check("episode favorites count on the line: 1 favorite", favoriteCount(runOf(w6).favorite) === "1 favorite");
  check("...2 favorites", favoriteCount({ episodes: ["1:1", "1:2"] }) === "2 favorites");
  check("...none: null", favoriteCount(null) === null && favoriteCount({ episodes: [] }) === null);
  check("a show favorite: the heading's mark, no count on the line", favoriteLabel(runOf(w1).favorite, runOf(w1).logs) === "favorited" && favoriteCount(runOf(w1).favorite) === null);
  check("card heart: an episode favorite in the run", cardHeart({}, runOf(w6).favorite, 1, 3) && !cardHeart({}, runOf(w6).favorite, 1, 2));
  check("card heart: the index's episode-level favorite", cardHeart({ heartEpisode: true }, null, 1, 2));
  check("card heart: a show-level favorite lights no card", !cardHeart({ heartEpisode: false }, runOf(w1).favorite, 1, 2));
  check("mergeFavorites alone keeps unrelated units", mergeFavorites(activityUnits([showFav("z", OTHER)])).length === 1);
}

console.log("binges (History's levels on a unit)");
{
  const MIN = 60_000;
  // n episodes of `runtime` minutes, watched `gap` minutes apart.
  const at = (n: number, runtime: number | null, gap: number, t0 = 90_000_000, season = 1) =>
    Array.from({ length: n }, (_, i) => log(season, n - i, { watchedMs: t0 - i * gap * MIN, runtime }));
  check("4 hour-long episodes in an evening: fire (4)", unitBingeLevel(at(4, 50, 55)) === 4);
  check("4 half-hour sitcom episodes: smoldering (1)", unitBingeLevel(at(4, 22, 25)) === 1);
  check("4 thirty-minute episodes: flickering (2)", unitBingeLevel(at(4, 30, 32)) === 2);
  check("4 thirty-five-minute episodes: kindling (3)", unitBingeLevel(at(4, 35, 37)) === 3);
  check("3 episodes (just under): none", unitBingeLevel(at(3, 60, 65)) === 0);
  check("an episode logged twice counts once", unitBingeLevel([...at(3, 60, 65), { ...at(3, 60, 65)[0], key: "dup" }]) === 0);
  check("marked together (one watch moment): none", unitBingeLevel(at(6, 45, 0)) === 0);
  check("closer together than the episodes could be watched: none", unitBingeLevel(at(5, 60, 5)) === 0);
  check("unknown runtimes count as 45 minutes: fire", unitBingeLevel(at(4, null, 50)) === 4);
  check("2 + 2 across two seasons: none (per season, as History)", unitBingeLevel([...at(2, 50, 55, 90_000_000, 2), ...at(2, 50, 55, 80_000_000, 1)]) === 0);
  check("no watch times: none", unitBingeLevel(logs(1, 5, 1)) === 0);
  const u = activityUnits(at(5, 50, 55))[0];
  check("a unit of 5 hour-long episodes: level 4, the line stays 5 episodes", u.type === "run" && u.binge === 4 && u.text === "5 episodes");
  const u3 = activityUnits(at(3, 50, 55))[0];
  check("a unit of 3: level 0", u3.type === "run" && u3.binge === 0);
  const fin = activityUnits(at(6, 50, 55).map((l) => ({ ...l, showDone: done([[1, 6]]) })))[0];
  check("finishing and binged: Finished Season 1 · 6 episodes, level 4", fin.type === "run" && fin.binge === 4 && fin.text === "Finished Season 1 · 6 episodes");
  const bulk = activityUnits(at(8, 45, 0).map((l) => ({ ...l, showDone: done([[1, 8]]) })))[0];
  check("a season marked at once: no binge", bulk.type === "run" && bulk.binge === 0);
  const withFav = activityUnits([...at(5, 50, 55), { kind: "favorite", key: "f", notes: [], subjects: [{ tmdbId: SHOW, season: 1, episode: 3 }] }])[0];
  check("binge with an episode favorite: both kept", withFav.type === "run" && withFav.binge === 4 && favoriteCount(withFav.favorite) === "1 favorite");
  const items = collapseFriendsItems(Array.from({ length: 4 }, (_, i) => ({ did: "d", rkey: `r${i}`, tmdbId: SHOW, season: 1, episode: 4 - i, watchedMs: 5_000_000 - i * 3_600_000, createdMs: 6_000_000 - i * 3_600_000 })));
  // The home card (the modata.dev Slow Horses report, Dec 2026): S2E3-E6
  // logged in a minute, watched over two days (E3 and E4 at one moment, then
  // a day apart each), the season's finale among them. Its label is
  // "Season 2" and its level smoldering; the label used to hide the word.
  const H = 3_600_000;
  const run = collapseFriendsItems([6, 5, 4, 3].map((e, i) => ({ did: "d", rkey: `s${e}`, tmdbId: SHOW, season: 2, episode: e, watchedMs: [48.35, 24, 0, 0][i] * H, createdMs: 200 * H - i * 1000 })));
  const card = run[0];
  const label = runLabel({ members: card.members, showDone: done([[1, 6], [2, 6], [3, 6]]), personDone: [1, 2] });
  const level = unitBingeLevel((card.members ?? []).map((m) => ({ ...m, runtime: null })));
  check("a binged run that finished a season: label Season 2, level 1", run.length === 1 && label === "Season 2" && level === 1, { label, level });
  check("...and the home card still shows the binge word (cardBinge)", cardBinge({ runLabel: label, binge: level }) === 1);
  const sw = { season: 2, episode: 6, episodes: 4 };
  check("cardWhat: binged show completion says just the word (no label)", cardWhat({ ...sw, runLabel: "Finished", binge: 3 }) === null);
  check("cardWhat: not binged, Finished stays", cardWhat({ ...sw, runLabel: "Finished", binge: 0 }) === "Finished");
  check("cardWhat: binged season labels and counts stay", cardWhat({ ...sw, runLabel: "Season 2", binge: 1 }) === "Season 2" && cardWhat({ ...sw, runLabel: "Seasons 1–3", binge: 4 }) === "Seasons 1–3" && cardWhat({ ...sw, runLabel: null, binge: 2 }) === "4 eps");
  check("cardBinge: Finished and binged keeps the word; no level, none", cardBinge({ runLabel: "Finished", binge: 4 }) === 4 && cardBinge({ runLabel: "Season 2", binge: 0 }) === 0 && cardBinge({}) === 0);
  check("the row's items carry watchedAt on every member", items.length === 1 && (items[0].members ?? []).every((m) => typeof m.watchedMs === "number") && unitBingeLevel(items[0].members ?? []) === 4);
}

console.log("one unit per show a day (the Bob's Burgers report)");
{
  const BOB = 32726;
  const L2 = (k: string, s: number, e: number, t: number): It => ({ kind: "log", key: k, tmdbId: BOB, season: s, episode: e, createdMs: t, watchedMs: t, notes: [], rewatch: true } as It);
  const F2 = (k: string, t: number): It => ({ kind: "favorite", key: k, createdMs: t, notes: [], subjects: [{ tmdbId: BOB, season: 5, episode: 6 }] });
  const orders: [string, It[]][] = [
    ["log S5E6, favorite, S8E7, S8E6 (the screenshot)", [L2("a", 5, 6, 40), F2("f", 30), L2("b", 8, 7, 20), L2("c", 8, 6, 10)]],
    ["favorite, log S5E6, S8E7, S8E6", [F2("f", 40), L2("a", 5, 6, 30), L2("b", 8, 7, 20), L2("c", 8, 6, 10)]],
    ["S8E7, S8E6, favorite, log S5E6", [L2("b", 8, 7, 40), L2("c", 8, 6, 30), F2("f", 20), L2("a", 5, 6, 10)]],
    ["S8E7, favorite, S8E6, log S5E6", [L2("b", 8, 7, 40), F2("f", 30), L2("c", 8, 6, 20), L2("a", 5, 6, 10)]],
  ];
  for (const [name, items] of orders) {
    const u = activityUnits(items);
    const r = u[0];
    check(`${name}: one unit, 3 episodes · 1 favorite`, u.length === 1 && r.type === "run" && r.text === "3 episodes" && favoriteCount(r.favorite) === "1 favorite" && eq(r.absorbed, ["f"]) && cardHeart({}, r.favorite, 5, 6), u.map((x) => x.type));
  }
  // Units order by their newest event.
  const mixed = [L2("a", 8, 7, 50), { kind: "log", key: "o1", tmdbId: OTHER, season: 1, episode: 1, createdMs: 45, notes: [] } as It, L2("b", 8, 6, 40), { kind: "watchlist", key: "w", createdMs: 42, notes: [], subjects: [{ tmdbId: 9, season: null, episode: null }] } as It];
  check("units order by their newest event", eq(one(mixed), ["[2 episodes] S8E7 S8E6", "[1 episode] B S1E1", "watchlist x1"]));
  // Pagination: the day's items regrouped as the next page arrives.
  const day = [L2("a", 8, 7, 50), L2("x", 8, 5, 45), { kind: "log", key: "o1", tmdbId: OTHER, season: 1, episode: 1, createdMs: 44, notes: [] } as It, L2("b", 8, 6, 40), L2("c", 8, 4, 30)];
  const page1 = activityUnits(day.slice(0, 3));
  const both = activityUnits(day);
  check("a show split across pages becomes one unit when the next page comes, same key", page1[0].type === "run" && both[0].type === "run" && both[0].logs.length === 4 && both[0].key === page1[0].key);
  // The binge level over the merged unit, still per season.
  const MIN = 60_000;
  const tv = (k: string, s: number, e: number, t: number): It => ({ kind: "log", key: k, tmdbId: SHOW, season: s, episode: e, createdMs: t, watchedMs: t, runtime: 50, notes: [] } as It);
  const morningEvening = [tv("e2", 1, 4, 600 * MIN), tv("e1", 1, 3, 545 * MIN), { kind: "log", key: "z", tmdbId: OTHER, season: 1, episode: 1, createdMs: 400 * MIN, notes: [] } as It, tv("m2", 1, 2, 160 * MIN), tv("m1", 1, 1, 100 * MIN)];
  const me = activityUnits(morningEvening)[0];
  check("2 in the morning and 2 in the evening of one season: one unit, a binge by History's per-day rate", me.type === "run" && me.logs.length === 4 && me.binge > 0);
  const twoSeasons = [tv("a2", 2, 2, 600 * MIN), tv("a1", 2, 1, 545 * MIN), tv("b2", 1, 9, 160 * MIN), tv("b1", 1, 8, 100 * MIN)];
  const ts = activityUnits(twoSeasons)[0];
  check("2 + 2 across two seasons: one unit, no binge (per season)", ts.type === "run" && ts.logs.length === 4 && ts.binge === 0);
}

console.log("home card label (same finishing rule)");
{
  const members = (s: number, hi: number, lo: number) => range(lo, hi).reverse().map((e) => ({ rkey: `r${s}-${e}`, season: s, episode: e }));
  const mk = (o: Partial<RowLogCard & { season: number; episode: number; showDone: ShowDone | null; personDone: number[] | null }>) => ({
    kind: "log" as const,
    did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
    tmdbId: SHOW,
    season: 2,
    episode: 8,
    episodes: 2,
    createdMs: 0,
    members: members(2, 8, 7),
    flags: { note: false, rewatch: false, heart: false },
    showDone: done([[1, 8], [2, 8]]) as ShowDone | null,
    personDone: null as number[] | null,
    ...o,
  });
  type Card = ReturnType<typeof mk>;
  const what = (c: Card) => friendsWhat({ ...c, runLabel: runLabel(c) });
  check("the last 2 of a finished season: Season 2", what(mk({})) === "Season 2");
  check("progress known and incomplete: 2 eps", what(mk({ personDone: [1] })) === "2 eps");
  check("no finale: 2 eps", what(mk({ episode: 6, members: members(2, 6, 5) })) === "2 eps");
  check("still airing: 2 eps", what(mk({ showDone: done([[1, 8]]) })) === "2 eps");
  check("a single finale ending the show: Finished", what(mk({ episodes: 1, members: members(2, 8, 8), showDone: done([[1, 8], [2, 8]], true) })) === "Finished");
  check("a single episode, nothing finished: S2E5", what(mk({ episode: 5, episodes: 1, members: members(2, 5, 5) })) === "S2E5");
  check("finished S1 and started S2: 3 eps", what(mk({ episodes: 3, members: [...members(2, 1, 1), ...members(1, 8, 7)] })) === "3 eps");
  const newer = mk({ episodes: 1, members: members(2, 8, 8), createdMs: 2, showDone: done([[1, 8], [2, 8]], true) });
  const older = mk({ season: 1, episode: 8, episodes: 1, members: members(1, 8, 8), createdMs: 1, showDone: done([[1, 8], [2, 8]], true) });
  const [merged] = mergeRowCards([newer, older]);
  check("merged neighbours with the show's finale: Finished", what(merged) === "Finished");
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall activity-units checks passed");
