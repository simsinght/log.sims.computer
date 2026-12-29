/**
 * The season backdrop pick's dates (src/lib/seasonWindow.ts): the window a
 * season's key art is looked for in, and its cut into the change log's
 * 14-day requests. No network. Run: node scripts/season-backdrop-check.ts.
 */
import fs from "node:fs";
import { changeLogSpans, seasonWindow } from "../src/lib/seasonWindow.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const today = "2026-12-29";
// Atlanta season 4: 2022-09-15 to 2022-11-10.
const w = seasonWindow(["2022-09-15", "2022-09-22", "2022-11-10", null], today);
check("from 60 days before the first episode to 30 after the last", w?.start === "2022-07-17" && w?.end === "2022-12-10", w);
check("not aired yet: no window", seasonWindow(["2027-03-01"], today) === null && seasonWindow([null], today) === null);
check("still airing: the window stops today", seasonWindow(["2026-12-10"], today)?.end === today);
const spans = changeLogSpans(w!);
check("14 days a request, back to back, covering the window", spans[0][0] === w!.start && spans[spans.length - 1][1] === w!.end && spans.every(([a, b]) => (Date.parse(b) - Date.parse(a)) / 86_400_000 <= 13) && spans.every((s, i) => i === 0 || Date.parse(s[0]) - Date.parse(spans[i - 1][1]) === 86_400_000), spans);
check("nothing asked of the change log before it starts (2012-10-05; TMDB refuses earlier dates)", changeLogSpans(seasonWindow(["2009-03-08", "2009-05-31"], today)!).length === 0);
check("a window across the start begins there", changeLogSpans({ start: "2012-09-01", end: "2012-10-20" })[0][0] === "2012-10-05");
check("a one-day drop costs 7 requests", changeLogSpans(seasonWindow(["2024-06-26"], today)!).length === 7);
// The Atlanta S4 shape: its key art and another repeat are passed over as
// the season poster's own art; the next image that passes the tests is taken,
// whatever its votes (a scene grab: the owner likes them).
const pick = fs.readFileSync("src/lib/seasonBackdrop.ts", "utf8");
check("past a poster repeat, the next passing candidate is taken (no vote rule)", !/supportedAfterRepeat|passedRepeat/.test(pick) && /SAME_ART_THRESHOLD\) continue;/.test(pick));
check("season answers re-measured after the rule change (s3)", /const VERSION = "s3";/.test(pick));
const queue = fs.readFileSync("src/lib/pickQueue.ts", "utf8");
const showPick = fs.readFileSync("src/lib/showBackdrop.ts", "utf8");
check("one measurement at a time process-wide, shows and seasons, bounded queue", /singleton\("__tvlogPickQueue", \(\) => \(\{ running: false/.test(queue) && /if \(Q\.waiting\.length >= MAX_WAITING\)/.test(queue) && /MAX_WAITING = 8;/.test(queue) && /runPicker\(\(\) => measure\(show, posterPath, window\)\)/.test(pick) && /runPicker\(\(\) => measure\(\{ \.\.\.show, posterPath, backdropPath \}\)\)/.test(showPick));
check("a second view joins the measuring under way", /let job = inFlight\.get\(key\);/.test(pick) && /let job = inFlight\.get\(key\);/.test(showPick));
check("pages don't wait for a never-measured pick (settle in place instead)", /const PICK_BUDGET_MS = 0;/.test(pick) && /const PICK_BUDGET_MS = 0;/.test(showPick));
check("the show pick backs off after a failure too", /failedUntil\.set\(key, Date\.now\(\) \+ RETRY_AFTER_MS\)/.test(showPick));
check("one answer store per process (a second module copy shares it)", /singleton\("__tvlogSeasonBackdrops", \(\) => openKeyValueMap<Answer>\("season-backdrops"\)\)/.test(pick) && /singleton\("__tvlogShowBackdrops", \(\) => openKeyValueMap<Pick>\("show-backdrops"\)\)/.test(showPick));
check("the queue counts its jobs and their time", /count\("backdrop\.jobs"\)/.test(queue) && /addMsSince\("backdrop\.jobMs", t0\)/.test(queue));
const api = fs.readFileSync("src/app/api/backdrop/route.ts", "utf8");
check("/api/backdrop: rate-limited per account, holds at most 12s", /if \(!buckets\(\)\.take\(agent\.did\)\)/.test(api) && /SETTLE_WAIT_MS = 12_000/.test(api));
check("a failure isn't stored and isn't retried for 10 minutes", /failedUntil\.set\(key, Date\.now\(\) \+ RETRY_AFTER_MS\)/.test(pick) && /RETRY_AFTER_MS = 10 \* 60_000/.test(pick) && /if \(a\) \{\s*count\("backdrop\.measured"\);\s*answers\(\)\.set\(key, a\);/.test(pick));
const page = fs.readFileSync("src/app/show/[tmdbId]/season/[season]/page.tsx", "utf8");
check("the season page tries the season's own art first, else today's choice", /pickSeasonArtState\(show, season/.test(page) && /path: seasonArt\.path \?\? showBackdrop\.path/.test(page));

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall season-backdrop checks passed");
