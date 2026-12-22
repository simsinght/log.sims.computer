/**
 * /activity's units (src/lib/friends/feed.ts activityUnits, stripCards,
 * runCoverage, showDone, wholeSpans, seasonSpans, runLabel, friendsWhat):
 * one person's run of one show is one unit, a heading with its coverage
 * ("5 episodes", "Season 2 and 4 episodes", "Seasons 1–3", "Finished") over
 * a strip of cards: episode stills, and posters for whole finished seasons
 * (consecutive ones merged) or a whole ended show. Nothing is hidden. The
 * home card says the same. Made-up data only.
 * Run with `node scripts/activity-units-check.ts` (Node >= 22.18).
 */
import {
  activityUnits,
  finishedSeasonEpisodes,
  friendsWhat,
  mergeRowCards,
  runCoverage,
  runLabel,
  seasonSpans,
  seasonsLabel,
  showDone,
  stripCards,
  wholeSpans,
  type ActivityUnit,
  type FoldItem,
  type RowLogCard,
  type ShowDone,
  type StripCard,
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

/** ShowDone with seasons [n, episodes]. */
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
const card = (c: StripCard<It>) =>
  c.type === "show" ? "Finished" : c.type === "seasons" ? seasonsLabel(c.from, c.to) : `${c.log.tmdbId === OTHER ? "B " : ""}S${c.log.season}E${c.log.episode}`;
/** A compact picture of units: "[coverage] card card …" per run, the kind for other items. */
function shape(units: ActivityUnit<It>[]): string[] {
  return units.map((u) => (u.type === "item" ? u.item.kind : `[${u.coverage}] ${u.cards.map(card).join(" ")}`));
}
const one = (items: It[]) => shape(activityUnits(items));
/** Shuffle (deterministic): bulk marks share a time, so order must not matter. */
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
  check("an undated episode: not finished", finishedSeasonEpisodes(2, [...eps(7), { episodeNumber: 8, airDate: null }], null, TODAY) === null);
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
  check("ended show, summary only: all regular seasons, ended", eq(showDone(ended, new Map(), TODAY), done([[1, 8], [2, 8], [3, 6]], true)));
  check("canceled counts as ended", showDone({ ...ended, status: "Canceled" }, new Map(), TODAY)?.ended === true);
  check("a listing wins over the summary", eq(showDone(ended, new Map([[3, eps(7)]]), TODAY), done([[1, 8], [2, 8], [3, 7]], true)));
  const running = { ...ended, status: "Returning Series", nextToAir: { season: 4 }, seasons: [...ended.seasons, { seasonNumber: 4, episodeCount: 10 }] };
  check("returning, next in S4: S1–3 finished, not ended", eq(showDone(running, new Map(), TODAY), done([[1, 8], [2, 8], [3, 6]], false)));
  check("status Ended but something scheduled: not ended", showDone({ ...ended, nextToAir: { season: 4 } }, new Map(), TODAY)?.ended === false);
}

console.log("units: one per run, nothing hidden");
{
  check("a single log: one unit, one card", eq(one([log(1, 4)]), ["[1 episode] S1E4"]));
  check("2 logs: one unit, 2 cards", eq(one(logs(1, 2, 1)), ["[2 episodes] S1E2 S1E1"]));
  const eleven = one(logs(1, 11, 1));
  check("11 logs: one unit, all 11 cards", eleven.length === 1 && eleven[0].split(" ").length === 13 && eleven[0].startsWith("[11 episodes] S1E11"), eleven);
  const thirty = activityUnits([...logs(2, 15, 1), ...logs(1, 15, 1)]);
  check("30 logs (nothing finished): one unit, 30 cards, newest first", thirty.length === 1 && thirty[0].type === "run" && thirty[0].cards.length === 30 && card(thirty[0].cards[0]) === "S2E15" && card(thirty[0].cards[29]) === "S1E1");
  const d15 = done([[1, 15], [2, 15]], false);
  const thirtyWhole = one([...logs(2, 15, 1, { showDone: d15 }), ...logs(1, 15, 1, { showDone: d15 })]);
  check("30 logs covering seasons 1–2: one poster card", eq(thirtyWhole, ["[Seasons 1–2] Seasons 1–2"]));
  const three = logs(1, 3, 1);
  check("the unit's key is its newest log's", activityUnits(three)[0].key === three[0].key);
}

console.log("coverage wording and poster cards");
{
  const d8 = done([[1, 8], [2, 8], [3, 8]]);
  check("a whole finished season: Season 2, one poster", eq(one(logs(2, 8, 1, { showDone: d8 })), ["[Season 2] Season 2"]));
  check("a season still airing: episodes", eq(one(logs(4, 3, 1, { showDone: d8 })), ["[3 episodes] S4E3 S4E2 S4E1"]));
  const shot = [...logs(4, 7, 1, { showDone: done([[3, 7], [4, 7]]) }), ...logs(3, 7, 4, { showDone: done([[3, 7], [4, 7]]) })];
  check("season + partial: Season 4 and 4 episodes, poster first", eq(one(shot), ["[Season 4 and 4 episodes] Season 4 S3E7 S3E6 S3E5 S3E4"]));
  const five = done([[1, 4], [2, 4], [3, 4], [4, 4], [5, 4]], true);
  const s13 = [...logs(3, 4, 1), ...logs(2, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: five }));
  check("seasons 1–3 of 5: Seasons 1–3", eq(one(s13), ["[Seasons 1–3] Seasons 1–3"]));
  const gap = [...logs(3, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: five }));
  check("non-adjacent seasons: Seasons 1 and 3, two posters", eq(one(gap), ["[Seasons 1 and 3] Season 3 Season 1"]));
  const three = [...logs(5, 4, 1), ...logs(3, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: five }));
  check("three apart: Seasons 1, 3 and 5", one(three)[0].startsWith("[Seasons 1, 3 and 5]"), one(three));
  const mixed = [...logs(5, 4, 1), ...logs(3, 4, 1), ...logs(2, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: five }));
  check("a range and a lone season: Seasons 1–3 and 5", one(mixed)[0].startsWith("[Seasons 1–3 and 5]"), one(mixed));
  const fin = done([[1, 4], [2, 4], [3, 3]], true);
  const all = [log(0, 1), ...logs(3, 3, 1), ...logs(2, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: fin }));
  const u = activityUnits(all)[0];
  check("a whole ended show: Finished, one poster card", eq(shape([u]), ["[Finished] Finished"]));
  check("...the Finished card holds every log, specials too", u.type === "run" && u.cards[0].type === "show" && u.cards[0].logs.length === 12);
  check("a one-season ended show: Finished", eq(one(logs(1, 6, 1, { showDone: done([[1, 6]], true) })), ["[Finished] Finished"]));
  check("a one-episode season alone: an episode card", eq(one(logs(1, 1, 1, { showDone: done([[1, 1], [2, 5]]) })), ["[1 episode] S1E1"]));
  check("specials stay episode cards", eq(one(logs(0, 2, 1, { showDone: done([[1, 8]]) })), ["[2 episodes] S0E2 S0E1"]));
  const missing = all.filter((l) => !(l.season === 2 && l.episode === 3));
  check("one episode missing: no Finished", one(missing)[0].startsWith("[Seasons 1 and 3 and 4 episodes]"), one(missing));
  check("runCoverage: episodes only", runCoverage([{ type: "episode", log: log(1, 1) }]) === "1 episode");
}

console.log("order independence and duplicates");
{
  const five = done([[1, 4], [2, 4], [3, 4], [4, 4], [5, 4]], true);
  const t = 5_000;
  // A bulk mark: one time for all.
  const set = [...logs(3, 4, 1), ...logs(2, 4, 1), ...logs(1, 4, 1), log(5, 2), log(5, 1)].map((l) => ({ ...l, createdMs: t, showDone: five }));
  const base = one(set);
  check("a bulk mark (one time): later seasons first, then the Seasons 1–3 poster", eq(base, ["[Seasons 1\u20133 and 2 episodes] S5E2 S5E1 Seasons 1\u20133"]), base);
  for (const seed of [3, 11, 29]) check(`shuffled (seed ${seed}): the same unit`, eq(one(shuffled(set, seed)), base), one(shuffled(set, seed)));
  const fin = done([[1, 3]], true);
  const dup = [...logs(1, 3, 1, { showDone: fin }), log(1, 2, { showDone: fin })];
  check("an episode logged twice: still Finished", eq(one(dup), ["[Finished] Finished"]));
  const twice = [log(1, 2), log(1, 2)];
  check("an episode logged twice, nothing finished: two cards", eq(one(twice), ["[2 episodes] S1E2 S1E2"]));
  check("stripCards: same cards for reversed input", eq(stripCards([...set].reverse()).map(card), stripCards(set).map(card)));
}

console.log("run boundaries, other items and notes");
{
  const split = [...logs(1, 3, 2), log(1, 1, { tmdbId: OTHER }), ...logs(1, 1, 1)];
  check("another show in between: two units for the same show", eq(one(split), ["[2 episodes] S1E3 S1E2", "[1 episode] B S1E1", "[1 episode] S1E1"]));
  const fav: It = { kind: "favorite", key: "fav1", notes: [] };
  check("a favorite among the logs is its own unit and ends the run", eq(one([...logs(1, 9, 8), fav, ...logs(1, 7, 6)]), ["[2 episodes] S1E9 S1E8", "favorite", "[2 episodes] S1E7 S1E6"]));
  check("events alone: untouched", eq(one([fav, { ...fav, key: "fav2" }, { kind: "watchlist", key: "w", notes: [] }]), ["favorite", "favorite", "watchlist"]));
  const noted = logs(1, 5, 1);
  noted[1].notes = ["a"];
  noted[4].notes = ["b"];
  const nu = activityUnits(noted)[0];
  check("notes stay with their logs in the unit (listed, nothing folded)", nu.type === "run" && nu.logs.flatMap((l) => l.notes).length === 2 && nu.cards.length === 5);
  const fin = done([[1, 3]], true);
  const inWhole = logs(1, 3, 1, { showDone: fin });
  inWhole[1].notes = ["c"];
  const wu = activityUnits(inWhole)[0];
  check("a note inside a Finished run: still listed with the unit", wu.type === "run" && wu.cards.length === 1 && wu.logs.some((l) => l.notes.length > 0));
  check("seasonSpans: 1,2,3,5 → [1,3],[5,5]", eq(seasonSpans([5, 1, 3, 2], done([[1, 2], [2, 2], [3, 2], [5, 2]])), [[1, 3], [5, 5]]));
  check("wholeSpans: none without data", eq(wholeSpans(logs(1, 3, 1), null), { finished: false, seasons: [] }));
}

console.log("home card label (unchanged)");
{
  const members = (s: number, hi: number, lo: number) => range(lo, hi).reverse().map((e) => ({ rkey: `r${s}-${e}`, season: s, episode: e }));
  const mk = (o: Partial<RowLogCard & { season: number; episode: number; showDone: ShowDone | null }>) => ({
    kind: "log" as const,
    did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
    tmdbId: SHOW,
    season: 2,
    episode: 8,
    episodes: 8,
    createdMs: 0,
    members: members(2, 8, 1),
    flags: { note: false, rewatch: false, heart: false },
    showDone: done([[1, 8], [2, 8]]) as ShowDone | null,
    ...o,
  });
  type Card = ReturnType<typeof mk>;
  const what = (c: Card) => friendsWhat({ ...c, runLabel: runLabel(c) });
  check("all of a finished season: Season 2", what(mk({})) === "Season 2");
  check("still airing: 8 eps", what(mk({ showDone: done([[1, 8]]) })) === "8 eps");
  check("seasons 1–2 of 3: Seasons 1–2", what(mk({ episodes: 16, members: [...members(2, 8, 1), ...members(1, 8, 1)], showDone: done([[1, 8], [2, 8], [3, 8]]) })) === "Seasons 1–2");
  check("the whole ended show: Finished", what(mk({ episodes: 16, members: [...members(2, 8, 1), ...members(1, 8, 1)], showDone: done([[1, 8], [2, 8]], true) })) === "Finished");
  const newer = mk({ episodes: 8, members: members(2, 8, 1), createdMs: 2, showDone: done([[1, 8], [2, 8]], true) });
  const older = mk({ season: 1, episode: 8, episodes: 8, members: members(1, 8, 1), createdMs: 1, showDone: done([[1, 8], [2, 8]], true) });
  const [merged] = mergeRowCards([newer, older]);
  check("merged neighbours covering the ended show: Finished", what(merged) === "Finished");
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall activity-units checks passed");
