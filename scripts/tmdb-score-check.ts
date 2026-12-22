/**
 * Offline checks for the TMDB score line (src/lib/tmdbScore.ts) on the show,
 * season and episode pages: formatting, the vote floor, missing or zero
 * fields (never a "0.0"), the season rule, and that only those three pages
 * and Settings' attribution use it. No network, no accounts.
 * Run: node scripts/tmdb-score-check.ts
 */
import fs from "node:fs";
import path from "node:path";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const S = await import("../src/lib/tmdbScore.ts");
const { MIN_TMDB_VOTES, compactCount, tmdbScoreLine, seasonScoreLine, voteAverage, voteCount } = S;

console.log("compact counts");
for (const [n, want] of [
  [0, "0"],
  [25, "25"],
  [589, "589"],
  [999, "999"],
  [1000, "1k"],
  [1234, "1.2k"],
  [9_960, "10k"],
  [14_200, "14k"],
  [19_378, "19k"],
  [999_499, "999k"],
  [999_500, "1M"],
  [1_250_000, "1.3M"],
  [12_400_000, "12M"],
] as [number, string][])
  check(`${n} → ${want}`, compactCount(n) === want, compactCount(n));

console.log("show / episode line");
check("floor is 25", MIN_TMDB_VOTES === 25);
check("Breaking Bad", tmdbScoreLine(8.962, 19378) === "TMDB 9.0 · 19k votes", tmdbScoreLine(8.962, 19378));
check("one decimal", tmdbScoreLine(8.45, 2213) === "TMDB 8.4 · 2.2k votes" || tmdbScoreLine(8.45, 2213) === "TMDB 8.5 · 2.2k votes");
check("an episode", tmdbScoreLine(8.5, 589) === "TMDB 8.5 · 589 votes", tmdbScoreLine(8.5, 589));
check("ten", tmdbScoreLine(10, 30) === "TMDB 10.0 · 30 votes");
check("at the floor", tmdbScoreLine(7.1, 25) === "TMDB 7.1 · 25 votes");
check("under the floor", tmdbScoreLine(9.9, 24) === null);
for (const [name, a, c] of [
  ["no fields (an old copy)", undefined, undefined],
  ["no count", 8, undefined],
  ["no average", undefined, 500],
  ["average 0", 0, 500],
  ["null", null, null],
  ["NaN", NaN, 500],
  ["over 10", 11, 500],
  ["negative count", 8, -1],
  ["fractional count", 8, 30.5],
] as [string, unknown, unknown][]) {
  const got = tmdbScoreLine(a as number, c as number);
  check(`nothing: ${name}`, got === null, got);
}
check("never 0.0", tmdbScoreLine(0, 100000) === null && seasonScoreLine(0, [100000]) === null);
check("parse: average", voteAverage(8.4) === 8.4 && voteAverage(0) === null && voteAverage("8") === null);
check("parse: count", voteCount(0) === 0 && voteCount(12) === 12 && voteCount(1.5) === null && voteCount(undefined) === null);

console.log("season line");
check("score only, no count", seasonScoreLine(8.4, [589, 400, 12]) === "TMDB 8.4", seasonScoreLine(8.4, [589]));
check("hidden when every episode is under the floor", seasonScoreLine(8.4, [24, 3, 0]) === null);
check("hidden with no episodes", seasonScoreLine(8.4, []) === null && seasonScoreLine(8.4, null) === null);
check("hidden with missing episode counts", seasonScoreLine(8.4, [undefined, null]) === null);
check("hidden without an average", seasonScoreLine(undefined, [500]) === null && seasonScoreLine(null, [500]) === null);

console.log("where it is used");
const root = new URL("..", import.meta.url).pathname;
const users: string[] = [];
function walk(dir: string): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(e.name) && /tmdbScoreLine|seasonScoreLine/.test(fs.readFileSync(p, "utf8")))
      users.push(path.relative(root, p));
  }
}
walk(path.join(root, "src"));
const allowed = new Set([
  "src/lib/tmdbScore.ts",
  "src/app/show/[tmdbId]/page.tsx",
  "src/app/show/[tmdbId]/season/[season]/page.tsx",
  "src/app/show/[tmdbId]/season/[season]/episode/[episode]/page.tsx",
]);
check("only the show, season and episode pages", users.every((u) => allowed.has(u)) && users.length === allowed.size, users);
const tmdbSrc = fs.readFileSync(path.join(root, "src/lib/tmdb.ts"), "utf8");
check("show detail keeps the score", /voteAverage: voteAverage\(raw\.vote_average\)/.test(tmdbSrc));
check("episodes keep the score", /voteCount: voteCount\(e\.vote_count\)/.test(tmdbSrc));
check("seasons keep the average", /voteAverage: voteAverage\(s\.vote_average\)/.test(tmdbSrc));
const settings = fs.readFileSync(path.join(root, "src/app/settings/page.tsx"), "utf8");
check(
  "Settings carries TMDB's attribution sentence",
  settings.includes('"This product uses the TMDB API but is not endorsed or certified by TMDB."'),
);

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall tmdb-score checks passed");
