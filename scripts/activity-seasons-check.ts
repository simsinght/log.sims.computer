/**
 * /activity's long runs, whole seasons and whole shows (src/lib/friends/feed.ts
 * activityRows, showDone, wholeSpans, seasonSpans, runLabel, friendsWhat):
 * one person's run of one show lists at most three rows and "and N more";
 * whole finished seasons logged in the run are one row each, consecutive ones
 * merged ("Seasons 1–3"); every aired regular episode of an ended show is one
 * "Finished" row; the home card says the same. Made-up data only.
 * Run with `node scripts/activity-seasons-check.ts` (Node >= 22.18).
 */
import {
  activityRows,
  finishedSeasonEpisodes,
  friendsWhat,
  mergeRowCards,
  runLabel,
  seasonSpans,
  seasonsLabel,
  showDone,
  wholeSpans,
  type ActivityRow,
  type FoldItem,
  type RowLogCard,
  type ShowDone,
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
function log(season: number, episode: number, o: Partial<It> = {}): It {
  return { kind: "log", key: `k${n++}`, tmdbId: SHOW, season, episode, showDone: null, notes: [], ...o };
}
/** Newest first: episodes hi..lo of a season. */
function logs(season: number, hi: number, lo: number, o: Partial<It> = {}): It[] {
  return range(lo, hi).reverse().map((e) => log(season, e, o));
}
/** A compact picture of rows: "S2E3", "Season 4", "Seasons 1–3", "Finished", "more 4", "favorite". */
function shape(rows: ActivityRow<It>[], opened = false): string[] {
  const out: string[] = [];
  for (const r of rows) {
    if (r.type === "more") {
      if (!opened) out.push(`more ${r.count}`);
      continue;
    }
    if (r.fold !== null && !opened) continue;
    if (r.type === "show") out.push("Finished");
    else if (r.type === "seasons") out.push(seasonsLabel(r.from, r.to));
    else if (r.item.kind !== "log") out.push(r.item.kind);
    else out.push(`${r.item.tmdbId === OTHER ? "B " : ""}S${r.item.season}E${r.item.episode}`);
  }
  return out;
}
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
  check("a listing wins over the summary (S3 has 7 on its listing)", eq(showDone(ended, new Map([[3, eps(7)]]), TODAY), done([[1, 8], [2, 8], [3, 7]], true)));
  check(
    "a listing numbered oddly: that season doesn't count, nor the show",
    eq(showDone(ended, new Map([[3, [{ episodeNumber: 2, airDate: "2026-01-01" }, { episodeNumber: 3, airDate: "2026-01-01" }]]]), TODAY), done([[1, 8], [2, 8]], false)),
  );
  const running = { ...ended, status: "Returning Series", nextToAir: { season: 4 }, seasons: [...ended.seasons, { seasonNumber: 4, episodeCount: 10 }] };
  check("returning, next in S4: S1–3 finished, not ended", eq(showDone(running, new Map(), TODAY), done([[1, 8], [2, 8], [3, 6]], false)));
  const midSeason = { ...ended, status: "Returning Series", nextToAir: { season: 3 }, lastAired: { season: 3, episode: 4 } };
  check("airing S3 (4 of 6 out): S1–2 only", eq(showDone(midSeason, new Map(), TODAY), done([[1, 8], [2, 8]], false)));
  check("status Ended but something scheduled: not ended", showDone({ ...ended, nextToAir: { season: 4 } }, new Map(), TODAY)?.ended === false);
}

console.log("the three-row cap");
{
  check("3 logs: all shown, no more", eq(shape(activityRows(logs(1, 3, 1))), ["S1E3", "S1E2", "S1E1"]));
  check("4 logs: 3 and 1 more", eq(shape(activityRows(logs(1, 4, 1))), ["S1E4", "S1E3", "S1E2", "more 1"]));
  const seven = activityRows(logs(1, 7, 1));
  check("7 logs: newest 3 and 4 more", eq(shape(seven), ["S1E7", "S1E6", "S1E5", "more 4"]));
  check("opened: all 7 in order", eq(shape(seven, true), ["S1E7", "S1E6", "S1E5", "S1E4", "S1E3", "S1E2", "S1E1"]));
}

console.log("whole seasons");
{
  const d8 = done([[1, 8], [2, 8], [3, 8]]);
  const whole = activityRows(logs(2, 8, 1, { showDone: d8 }));
  check("a whole finished season: one row", eq(shape(whole), ["Season 2"]));
  check("...holding all 8 logs", whole[0].type === "seasons" && whole[0].logs.length === 8);
  check("a season still airing stays episodes (capped)", eq(shape(activityRows(logs(4, 8, 1, { showDone: d8 }))), ["S4E8", "S4E7", "S4E6", "more 5"]));
  check("a finished season partly logged stays episodes", eq(shape(activityRows(logs(2, 8, 2, { showDone: d8 }))), ["S2E8", "S2E7", "S2E6", "more 4"]));
  // The owner's screenshot: S4E7..S4E1 then S3E7..S3E4 in one run.
  const shot = (dn: ShowDone | null) => [...logs(4, 7, 1, { showDone: dn }), ...logs(3, 7, 4, { showDone: dn })];
  check("screenshot, S4 finished with 7: Season 4, then S3 capped", eq(shape(activityRows(shot(done([[3, 7], [4, 7]])))), ["Season 4", "S3E7", "S3E6", "more 2"]));
  check("screenshot, S4 has 8: 3 and 8 more", eq(shape(activityRows(shot(done([[3, 7], [4, 8]])))), ["S4E7", "S4E6", "S4E5", "more 8"]));
  check("specials stay episodes", eq(shape(activityRows(logs(0, 4, 1, { showDone: done([[1, 8]]) }))), ["S0E4", "S0E3", "S0E2", "more 1"]));
  check("a one-episode season alone is no season row", eq(shape(activityRows(logs(1, 1, 1, { showDone: done([[1, 1], [2, 5]]) }))), ["S1E1"]));
}

console.log("season ranges");
{
  const five = done([[1, 4], [2, 4], [3, 4], [4, 4], [5, 4]], true);
  const s13 = [...logs(3, 4, 1), ...logs(2, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: five }));
  check("seasons 1–3 of an ended 5: one range row", eq(shape(activityRows(s13)), ["Seasons 1–3"]));
  const rr = activityRows(s13)[0];
  check("...holding all 12 logs", rr.type === "seasons" && rr.logs.length === 12 && rr.from === 1 && rr.to === 3);
  const airing = done([[1, 4], [2, 4], [3, 4]], false);
  const allAired = [...logs(3, 4, 1), ...logs(2, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: airing }));
  check("every aired season of a show still running: Seasons 1–3 (not Finished)", eq(shape(activityRows(allAired)), ["Seasons 1–3"]));
  const gap = [...logs(3, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: five }));
  check("non-adjacent seasons stay separate", eq(shape(activityRows(gap)), ["Season 3", "Season 1"]));
  const withPartial = [...logs(4, 2, 1), ...logs(3, 4, 1), ...logs(2, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: five }));
  check("range plus a partial season: episodes, then the range row", eq(shape(activityRows(withPartial)), ["S4E2", "S4E1", "Seasons 1–3"]));
  const withPartial5 = [...logs(4, 4, 1), ...logs(3, 4, 1), ...logs(2, 4, 1), ...logs(1, 4, 1), log(5, 1)].map((l) => ({ ...l, showDone: five }));
  check("S1–4 whole plus S5E1: one range row and the episode", eq(shape(activityRows(withPartial5)), ["Seasons 1–4", "S5E1"]));
}

console.log("whole ended show");
{
  const three = done([[1, 4], [2, 4], [3, 3]], true);
  const all = [log(0, 1), ...logs(3, 3, 1), ...logs(2, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: three }));
  const rows = activityRows(all);
  check("every aired regular episode of an ended show: one Finished row", eq(shape(rows), ["Finished"]));
  check("...the row holds every log of the run, specials too", rows[0].type === "show" && rows[0].logs.length === 12);
  check("specials not needed", eq(shape(activityRows(all.filter((l) => l.season !== 0))), ["Finished"]));
  check("order doesn't matter (a bulk mark at one time)", eq(shape(activityRows(shuffled(all))), ["Finished"]));
  check("duplicates (an episode logged twice) don't matter", eq(shape(activityRows([...all, { ...all[3], key: "dup" }])), ["Finished"]));
  const missing = all.filter((l) => !(l.season === 2 && l.episode === 3));
  check("one episode missing: no Finished (seasons 1 and 3 rows, S2 episodes)", eq(shape(activityRows(missing)), ["S0E1", "Season 3", "S2E4", "more 3"]), shape(activityRows(missing)));
  const one = done([[1, 6]], true);
  check("a one-season ended show says Finished, not Season 1", eq(shape(activityRows(logs(1, 6, 1, { showDone: one }))), ["Finished"]));
  check("a one-episode ended show: no Finished for a single log", eq(shape(activityRows(logs(1, 1, 1, { showDone: done([[1, 1]], true) }))), ["S1E1"]));
}

console.log("order independence");
{
  const five = done([[1, 4], [2, 4], [3, 4], [4, 4], [5, 4]], true);
  const set = [...logs(3, 4, 1), ...logs(2, 4, 1), ...logs(1, 4, 1), log(5, 2)].map((l) => ({ ...l, showDone: five }));
  for (const seed of [3, 11, 29]) {
    const sh = shape(activityRows(shuffled(set, seed)), true).sort();
    check(`shuffled (seed ${seed}): the same rows`, eq(sh, ["S5E2", "Seasons 1–3"].sort()), sh);
  }
}

console.log("notes, run boundaries and other items");
{
  const three = done([[1, 4], [2, 4], [3, 3]], true);
  const all = [...logs(3, 3, 1), ...logs(2, 4, 1), ...logs(1, 4, 1)].map((l) => ({ ...l, showDone: three }));
  all[5].notes = ["(a note)"];
  const r = activityRows(all);
  check(
    "a noted episode inside a whole show: the Finished row forms and carries the note",
    eq(shape(r), ["Finished"]) && r[0].type === "show" && r[0].logs.some((l) => l.notes.length > 0),
  );
  const split = [...logs(1, 8, 5), log(1, 1, { tmdbId: OTHER }), ...logs(1, 4, 3)];
  check("another show in between: two runs, each capped", eq(shape(activityRows(split)), ["S1E8", "S1E7", "S1E6", "more 1", "B S1E1", "S1E4", "S1E3"]));
  const fav: It = { kind: "favorite", key: "fav1", notes: [] };
  check("a favorite among the logs is its own row and ends the run", eq(shape(activityRows([...logs(1, 9, 8), fav, ...logs(1, 7, 2)])), ["S1E9", "S1E8", "favorite", "S1E7", "S1E6", "S1E5", "more 3"]));
  const noted = logs(1, 7, 1);
  noted[5].notes = ["(a note)"];
  check("a log with a note is never folded", eq(shape(activityRows(noted)), ["S1E7", "S1E6", "S1E5", "S1E2", "more 3"]));
  const kept = logs(1, 7, 1);
  check("the linked entry (keep) shows", eq(shape(activityRows(kept, undefined, kept[6].key)), ["S1E7", "S1E6", "S1E5", "S1E1", "more 3"]));
  check("seasonSpans: 1,2,3,5 → [1,3],[5,5]", eq(seasonSpans([5, 1, 3, 2], done([[1, 2], [2, 2], [3, 2], [5, 2]])), [[1, 3], [5, 5]]));
  check("wholeSpans: none without data", eq(wholeSpans(logs(1, 3, 1), null), { finished: false, seasons: [] }));
}

console.log("home card label");
{
  const members = (s: number, hi: number, lo: number) => range(lo, hi).reverse().map((e) => ({ rkey: `r${s}-${e}`, season: s, episode: e }));
  const card = (o: Partial<RowLogCard & { season: number; episode: number; showDone: ShowDone | null }>) => ({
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
  type Card = ReturnType<typeof card>;
  const what = (c: Card) => friendsWhat({ ...c, runLabel: runLabel(c) });
  check("all of a finished season: Season 2", what(card({})) === "Season 2");
  check("still airing: 8 eps", what(card({ showDone: done([[1, 8]]) })) === "8 eps");
  check("one missing: 7 eps", what(card({ episodes: 7, members: members(2, 8, 2) })) === "7 eps");
  check("a season plus another season's episode: 9 eps", what(card({ episodes: 9, members: [...members(2, 8, 1), { rkey: "x", season: 1, episode: 8 }] })) === "9 eps");
  check("a single episode stays S2E8", friendsWhat({ season: 2, episode: 8, episodes: 1, runLabel: "Finished" }) === "S2E8");
  const s12 = card({ episodes: 16, members: [...members(2, 8, 1), ...members(1, 8, 1)], showDone: done([[1, 8], [2, 8], [3, 8]]) });
  check("seasons 1–2 of 3: Seasons 1–2", what(s12) === "Seasons 1–2");
  const fin = card({ episodes: 16, members: [...members(2, 8, 1), ...members(1, 8, 1)], showDone: done([[1, 8], [2, 8]], true) });
  check("the whole ended show: Finished", what(fin) === "Finished");
  check("...with specials too: Finished", what({ ...fin, episodes: 17, members: [...(fin.members ?? []), { rkey: "s", season: 0, episode: 1 }] }) === "Finished");
  check("a one-season ended show: Finished", what(card({ season: 1, episodes: 6, members: members(1, 6, 1), showDone: done([[1, 6]], true) })) === "Finished");
  const gap = card({ episodes: 16, members: [...members(3, 8, 1), ...members(1, 8, 1)], showDone: done([[1, 8], [2, 8], [3, 8]]) });
  check("non-adjacent seasons on one card: 16 eps", what(gap) === "16 eps");
  // Two side-by-side runs (a day apart) merged by the row: whole together.
  const newer = card({ episodes: 8, members: members(2, 8, 1), createdMs: 2, showDone: done([[1, 8], [2, 8]], true) });
  const older = card({ season: 1, episode: 8, episodes: 8, members: members(1, 8, 1), createdMs: 1, showDone: done([[1, 8], [2, 8]], true) });
  const [merged] = mergeRowCards([newer, older]);
  check("merged neighbours covering the ended show: Finished", what(merged) === "Finished");
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall activity-seasons checks passed");
