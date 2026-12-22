/**
 * Offline checks for TMDB's attribution at the bottom of Settings: the exact
 * sentence, the logo file (TMDB's official SVG, small, no scripts), and the
 * link out to themoviedb.org in a new tab. No network, no accounts.
 * Run: node scripts/tmdb-credit-check.ts
 */
import fs from "node:fs";

let failures = 0;
function check(name: string, cond: boolean): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}

const page = fs.readFileSync(new URL("../src/app/settings/page.tsx", import.meta.url), "utf8");
const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
const SENTENCE = "This product uses the TMDB API but is not endorsed or certified by TMDB.";
check("Settings carries the exact sentence", page.includes(`"${SENTENCE}"`));
check("README carries the same sentence", readme.includes(SENTENCE));
check("links to themoviedb.org", page.includes('const TMDB_URL = "https://www.themoviedb.org/";') && page.includes("href={TMDB_URL}"));
check("opens outside tvlog", /href=\{TMDB_URL\}\s+target="_blank"\s+rel="noopener noreferrer"/.test(page));
check("draws the local logo, 14px tall", page.includes('src="/tmdb-logo.svg"') && page.includes("h-3.5"));
check("names its source", page.includes("https://www.themoviedb.org/about/logos-attribution"));
check("after everything else on the page", page.indexOf("data-tmdb-credit") > page.indexOf("<SettingsClient"));

const svg = fs.readFileSync(new URL("../public/tmdb-logo.svg", import.meta.url), "utf8");
check("logo is an SVG", svg.trimStart().startsWith("<svg"));
check("logo is small", svg.length < 8 * 1024);
check("logo has no script, handlers or external refs", !/<script|\son\w+=|href="http|xlink:href="http/i.test(svg));
check("logo keeps TMDB's colours (not recoloured)", svg.includes("#90cea1") && svg.includes("#00b3e5"));

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall tmdb-credit checks passed");
