/**
 * The show page's year line genres (src/lib/yearLineGenres.ts): TMDB's
 * order, Animation (genre 16) left out by id, at most three. No network.
 * Run: node scripts/year-line-check.ts.
 */
import fs from "node:fs";
import { yearLineGenres } from "../src/lib/yearLineGenres.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const g = (id: number, name: string) => ({ id, name });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const edgerunners = yearLineGenres([g(16, "Animation"), g(10759, "Action & Adventure"), g(10765, "Sci-Fi & Fantasy")]);
check("Animation is left out (Edgerunners: two lines, not three)", same(edgerunners, ["Action & Adventure", "Sci-Fi & Fantasy"]), edgerunners);
check("by id, not name: a genre named Animation with another id stays", same(yearLineGenres([g(99, "Animation")]), ["Animation"]));
check("only Animation: no genres", same(yearLineGenres([g(16, "Animation")]), []));
check("at most three, in TMDB's order, after dropping Animation", same(yearLineGenres([g(16, "Animation"), g(35, "Comedy"), g(18, "Drama"), g(9648, "Mystery"), g(80, "Crime")]), ["Comedy", "Drama", "Mystery"]));
check("no genres: none", same(yearLineGenres([]), []));
const page = fs.readFileSync("src/app/show/[tmdbId]/page.tsx", "utf8");
check("the show page's year line uses it", /genres=\{yearLineGenres\(show\.genres\)\}/.test(page));

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall year-line checks passed");
