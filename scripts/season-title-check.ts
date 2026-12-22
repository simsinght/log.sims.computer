/**
 * Offline checks for a season named after its show (src/lib/seasonTitle.ts):
 * "Cyberpunk: Edgerunners 2" beside "Cyberpunk: Edgerunners" reads twice, so
 * the season's name stands alone; the places that show both titles together
 * go through the helper. No network, no accounts.
 * Run: node scripts/season-title-check.ts
 */
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const { seasonRepeatsShow, showAndSeason, showSeasonText, episodeTitlePrefix } = await import("../src/lib/seasonTitle.ts");

const show = "Cyberpunk: Edgerunners";
const repeats = [
  "Cyberpunk: Edgerunners",
  "Cyberpunk: Edgerunners 2",
  "cyberpunk: edgerunners 2",
  "  Cyberpunk: Edgerunners  ",
  "Cyberpunk: Edgerunners Season 2",
  "Cyberpunk: Edgerunners: Season 2",
  "Cyberpunk: Edgerunners - Part 2",
  "Cyberpunk: Edgerunners II",
];
for (const s of repeats) check(`repeats: ${s}`, seasonRepeatsShow(show, s));
const distinct: [string, string][] = [
  [show, "Season 2"],
  [show, "Specials"],
  [show, "Cyberpunk: Edgerunners Origins"],
  ["Dexter", "Dexterix"],
  ["Dexter", "Dexter: New Blood"],
  ["Avatar: The Last Airbender", "Book One: Water"],
  ["", "Season 1"],
];
for (const [sh, s] of distinct) check(`distinct: ${sh} / ${s}`, !seasonRepeatsShow(sh, s));

check("showAndSeason drops the show", showAndSeason(show, "Cyberpunk: Edgerunners 2").show === null);
check("showAndSeason keeps both", showAndSeason(show, "Season 2").show === show);
check("text: repeat", showSeasonText(show, "Cyberpunk: Edgerunners 2") === "Cyberpunk: Edgerunners 2");
check("text: both", showSeasonText(show, "Season 2") === `${show} — Season 2`);

// The places that show the two titles together use the helper. (The season
// page keeps the show's line above a season named after it: the way back.)
for (const f of [
  "src/app/show/[tmdbId]/season/[season]/page.tsx",
  "src/app/show/[tmdbId]/season/[season]/episode/[episode]/page.tsx",
  "src/components/HistoryShows.tsx",
]) {
  check(`${f} uses lib/seasonTitle`, fs.readFileSync(f, "utf8").includes('from "@/lib/seasonTitle"'));
}

// The episode title's prefix: "E1" when the breadcrumb says "Season N".
const prefixes: [string, number, number, string][] = [
  ["Season 1", 1, 1, "E1"],
  ["season 12", 12, 3, "E3"],
  [" Season 01 ", 1, 2, "E2"],
  ["Season 2", 1, 1, "S1E1"], // a name that says another number
  ["Cyberpunk: Edgerunners 2", 2, 1, "S2E1"],
  ["Specials", 0, 4, "S0E4"],
  ["Book One: Water", 1, 1, "S1E1"],
  ["Season 1: The Beginning", 1, 1, "S1E1"],
];
for (const [name, se, ep, want] of prefixes) {
  const got = episodeTitlePrefix(name, se, ep);
  check(`prefix: ${name} S${se}E${ep} -> ${want}`, got === want, got);
}
const episodePage = fs.readFileSync("src/app/show/[tmdbId]/season/[season]/episode/[episode]/page.tsx", "utf8");
check("episode page: the title uses the prefix; Copy show and episode keeps S#E#", /\{prefix\} · <\/span>/.test(episodePage) && /"Copy show and episode", copy: `\$\{show\.title\} \$\{label\} · \$\{name\}`/.test(episodePage));

const seasonPage = fs.readFileSync("src/app/show/[tmdbId]/season/[season]/page.tsx", "utf8");
check("season page: the show's line always shows (no seasonRepeatsShow there)", !seasonPage.includes("seasonRepeatsShow") && /<CrumbLink href=\{showHref\(show\.tmdbId\)\}/.test(seasonPage));
check("season page: the heading has no link in it", !/<CopyHold\s+as="h1"[\s\S]*?<Link[\s\S]*?<\/CopyHold>/.test(seasonPage.slice(seasonPage.indexOf('<CopyHold\n                as="h1"'), seasonPage.indexOf("</CopyHold>") + 11)));

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall ok");
