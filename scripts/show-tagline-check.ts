/**
 * The show page's tagline rule (src/lib/showTagline.ts). No network.
 * Run: node scripts/show-tagline-check.ts.
 */
import { showTagline } from "../src/lib/showTagline.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

check("a tagline is shown as given", showTagline("Change the equation.", "Breaking Bad", "Walter White, a teacher.") === "Change the equation.");
check("none: nothing", showTagline("  ", "Kohrra", "A bridegroom is found dead.") === null);
check("the title again: nothing", showTagline("Breaking Bad!", "Breaking Bad", "Walter White.") === null);
check("the overview's first sentence again: nothing", showTagline("A town with a secret.", "X", "A town with a secret. Then more happens.") === null);
check("a tagline that merely starts like the overview's later text is kept", showTagline("Every path has a price.", "The Last of Us", "Twenty years after. Every path has a price.") === "Every path has a price.");

if (failures > 0) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall show-tagline checks passed");
