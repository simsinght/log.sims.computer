/**
 * The show and season pages' hero backdrop is fetched at HERO_BACKDROP_SIZE
 * (TMDB w1280), never "original" (sharp's first resize of an original cost
 * 1.5-2 s on the production server). Source check: both pages build the
 * hero URL with the constant. Run with `node scripts/hero-size-check.ts`.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const read = (f: string) => fs.readFileSync(path.join(ROOT, f), "utf8");
const hero = read("src/components/HeroBackdrop.tsx");
check("HERO_BACKDROP_SIZE is w1280", /export const HERO_BACKDROP_SIZE = "w1280";/.test(hero));
for (const f of ["src/app/show/[tmdbId]/page.tsx", "src/app/show/[tmdbId]/season/[season]/page.tsx"]) {
  const src = read(f);
  const line = src.split("\n").find((l) => l.includes("const heroBackdropUrl")) ?? "";
  check(`${f}: hero URL at HERO_BACKDROP_SIZE`, line.includes("HERO_BACKDROP_SIZE") && !line.includes('"original"'), line.trim());
}
if (failures) {
  console.log(`\n${failures} hero-size check(s) FAILED`);
  process.exit(1);
}
console.log("\nall hero-size checks passed");
