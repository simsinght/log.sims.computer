/**
 * /activity's long runs and whole seasons (src/lib/friends/feed.ts
 * activityRows, finishedSeasonEpisodes, coversSeason, runIsWholeSeason,
 * friendsWhat): one person's run of one show lists at most three rows and
 * "and N more"; a whole finished season logged in the run is one row; the
 * home card says "Season N" for a whole finished season. Made-up data only.
 * Run with `node scripts/activity-seasons-check.ts` (Node >= 22.18).
 */
import {
  activityRows,
  coversSeason,
  finishedSeasonEpisodes,
  friendsWhat,
  mergeRowCards,
  runIsWholeSeason,
  type ActivityRow,
  type FoldItem,
  type RowLogCard,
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

let n = 0;
function log(season: number, episode: number, o: Partial<It> = {}): It {
  return { kind: "log", key: `k${n++}`, tmdbId: SHOW, season, episode, seasonAired: null, notes: [], ...o };
}
/** Newest first: episodes hi..lo of a season. */
function logs(season: number, hi: number, lo: number, o: Partial<It> = {}): It[] {
  return range(lo, hi).reverse().map((e) => log(season, e, o));
}
/** A compact picture of rows: "S2E3", "Season 4", "+2" (folded), "more 4", "fav". */
function shape(rows: ActivityRow<It>[], opened = false): string[] {
  const out: string[] = [];
  for (const r of rows) {
    if (r.type === "more") {
      if (!opened) out.push(`more ${r.count}`);
      continue;
    }
    if (r.fold !== null && !opened) continue;
    if (r.type === "season") out.push(`Season ${r.season}`);
    else if (r.item.kind !== "log") out.push(r.item.kind);
    else out.push(`${r.item.tmdbId === OTHER ? "B " : ""}S${r.item.season}E${r.item.episode}`);
  }
  return out;
}
const eq = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);

console.log("finished seasons");
{
  const eps = (k: number, last = "2026-11-01") => range(1, k).map((e) => ({ episodeNumber: e, airDate: e === k ? last : "2026-10-01" }));
  check("all aired, nothing next: finished", eq((finishedSeasonEpisodes(2, eps(8), null, TODAY) ?? []).map(String), range(1, 8).map(String)));
  check("next episode in a later season: still finished", finishedSeasonEpisodes(2, eps(8), { season: 3 }, TODAY) !== null);
  check("next episode in this season: still airing", finishedSeasonEpisodes(2, eps(8), { season: 2 }, TODAY) === null);
  check("an episode dated after today: still airing", finishedSeasonEpisodes(2, eps(8, "2026-12-27"), null, TODAY) === null);
  check("an undated episode: not finished", finishedSeasonEpisodes(2, [...eps(7), { episodeNumber: 8, airDate: null }], null, TODAY) === null);
  check("specials never count", finishedSeasonEpisodes(0, eps(5), null, TODAY) === null);
  check("a one-episode season doesn't count", finishedSeasonEpisodes(1, eps(1), null, TODAY) === null);
  check("no listing: null", finishedSeasonEpisodes(1, null, null, TODAY) === null);
  check("covers: every aired one logged", coversSeason([1, 2, 3], [3, 2, 1, 2]));
  check("covers: one missing", !coversSeason([1, 2, 3], [1, 3]));
}

console.log("the three-row cap");
{
  check("3 logs: all shown, no more", eq(shape(activityRows(logs(1, 3, 1))), ["S1E3", "S1E2", "S1E1"]));
  check("4 logs: 3 and 1 more", eq(shape(activityRows(logs(1, 4, 1))), ["S1E4", "S1E3", "S1E2", "more 1"]));
  const seven = activityRows(logs(1, 7, 1));
  check("7 logs: newest 3 and 4 more", eq(shape(seven), ["S1E7", "S1E6", "S1E5", "more 4"]));
  check("opened: all 7 in order", eq(shape(seven, true), ["S1E7", "S1E6", "S1E5", "S1E4", "S1E3", "S1E2", "S1E1"]));
  const more = seven.find((r) => r.type === "more");
  check("the more row names its run (the run's first item)", more?.type === "more" && more.run === (seven[0] as { item: It }).item.key);
}

console.log("whole seasons");
{
  const aired8 = range(1, 8);
  const whole = activityRows(logs(2, 8, 1, { seasonAired: aired8 }));
  check("a whole finished season: one row", eq(shape(whole), ["Season 2"]));
  const s = whole[0];
  check("...holding all 8 logs, newest first", s.type === "season" && s.logs.length === 8 && s.logs[0].episode === 8);
  check("a season still airing stays episodes (capped)", eq(shape(activityRows(logs(2, 8, 1, { seasonAired: null }))), ["S2E8", "S2E7", "S2E6", "more 5"]));
  check("a finished season partly logged stays episodes", eq(shape(activityRows(logs(2, 8, 2, { seasonAired: aired8 }))), ["S2E8", "S2E7", "S2E6", "more 4"]));
  // The owner's screenshot: S4E7..S4E1 then S3E7..S3E4 in one run.
  const shot = (s4: number[] | null, s3: number[] | null) => [...logs(4, 7, 1, { seasonAired: s4 }), ...logs(3, 7, 4, { seasonAired: s3 })];
  check("screenshot, S4 finished with 7 episodes: Season 4, then S3 capped", eq(shape(activityRows(shot(range(1, 7), range(1, 7)))), ["Season 4", "S3E7", "S3E6", "more 2"]));
  check("screenshot, S4 has 8 aired episodes: 11 episode rows, 3 and 8 more", eq(shape(activityRows(shot(range(1, 8), range(1, 7)))), ["S4E7", "S4E6", "S4E5", "more 8"]));
  check("screenshot, S4 still airing: the same", eq(shape(activityRows(shot(null, null))), ["S4E7", "S4E6", "S4E5", "more 8"]));
  check("two whole seasons in one run: two rows", eq(shape(activityRows([...logs(4, 7, 1, { seasonAired: range(1, 7) }), ...logs(3, 6, 1, { seasonAired: range(1, 6) })])), ["Season 4", "Season 3"]));
  // Specials: logged, all of them, still episodes.
  check("specials stay episodes", eq(shape(activityRows(logs(0, 4, 1, { seasonAired: range(1, 4) }))), ["S0E4", "S0E3", "S0E2", "more 1"]));
  // A rewatched episode inside a whole season folds into it too.
  const rewatch = [...logs(2, 8, 5, { seasonAired: aired8 }), log(2, 5, { seasonAired: aired8 }), ...logs(2, 4, 1, { seasonAired: aired8 })];
  const rw = activityRows(rewatch);
  check("a re-logged episode joins the season row", eq(shape(rw), ["Season 2"]) && rw[0].type === "season" && rw[0].logs.length === 9);
}

console.log("run boundaries and other items");
{
  const split = [...logs(1, 8, 5), log(1, 1, { tmdbId: OTHER }), ...logs(1, 4, 3)];
  check("another show in between: two runs, each capped", eq(shape(activityRows(split)), ["S1E8", "S1E7", "S1E6", "more 1", "B S1E1", "S1E4", "S1E3"]));
  const fav: It = { kind: "favorite", key: "fav1", notes: [] };
  const withFav = [...logs(1, 9, 8), fav, ...logs(1, 7, 2)];
  check("a favorite among the logs is its own row and ends the run", eq(shape(activityRows(withFav)), ["S1E9", "S1E8", "favorite", "S1E7", "S1E6", "S1E5", "more 3"]));
  const noted = logs(1, 7, 1);
  noted[5].notes = ["(a note)"];
  check("a log with a note is never folded", eq(shape(activityRows(noted)), ["S1E7", "S1E6", "S1E5", "S1E2", "more 3"]));
  const kept = logs(1, 7, 1);
  check("the linked entry (keep) shows", eq(shape(activityRows(kept, undefined, kept[6].key)), ["S1E7", "S1E6", "S1E5", "S1E1", "more 3"]));
  check("events alone: untouched", eq(shape(activityRows([fav, { ...fav, key: "fav2" }, { kind: "watchlist", key: "w", notes: [] }])), ["favorite", "favorite", "watchlist"]));
}

console.log("home card label");
{
  const members = (s: number, hi: number, lo: number) => range(lo, hi).reverse().map((e) => ({ rkey: `r${s}-${e}`, season: s, episode: e }));
  const card = (o: Partial<RowLogCard & { season: number; episode: number; seasonAired: number[] | null }>) => ({
    kind: "log" as const,
    did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa",
    tmdbId: SHOW,
    season: 2,
    episode: 8,
    episodes: 8,
    createdMs: 0,
    members: members(2, 8, 1),
    flags: { note: false, rewatch: false, heart: false },
    seasonAired: range(1, 8),
    ...o,
  });
  const whole = card({});
  check("all of a finished season: Season 2", friendsWhat({ ...whole, wholeSeason: runIsWholeSeason(whole) }) === "Season 2");
  const airing = card({ seasonAired: null });
  check("still airing: 8 eps", friendsWhat({ ...airing, wholeSeason: runIsWholeSeason(airing) }) === "8 eps");
  const part = card({ episodes: 7, members: members(2, 8, 2) });
  check("one missing: 7 eps", friendsWhat({ ...part, wholeSeason: runIsWholeSeason(part) }) === "7 eps");
  const cross = card({ episodes: 9, members: [...members(2, 8, 1), { rkey: "x", season: 1, episode: 10 }] });
  check("a season plus another season's episode: 9 eps", friendsWhat({ ...cross, wholeSeason: runIsWholeSeason(cross) }) === "9 eps");
  check("a single episode stays S2E8", friendsWhat({ season: 2, episode: 8, episodes: 1, wholeSeason: true }) === "S2E8");
  // Two side-by-side runs of one season (a day apart) merged by the row: whole together.
  const newer = card({ episodes: 4, members: members(2, 8, 5), createdMs: 2 });
  const older = card({ episode: 4, episodes: 4, members: members(2, 4, 1), createdMs: 1 });
  const [merged] = mergeRowCards([newer, older]);
  check("merged neighbours covering the season: Season 2", merged.kind === "log" && friendsWhat({ ...(merged as typeof newer), wholeSeason: runIsWholeSeason(merged as typeof newer) }) === "Season 2");
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall activity-seasons checks passed");
