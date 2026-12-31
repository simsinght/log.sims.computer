/**
 * Offline checks for the floating stack's lift (src/lib/client/bottomLift.ts,
 * used by FloatingNav): back on screen when the installed app returns from
 * an external link's Safari sheet with a layout viewport taller than the
 * screen; untouched everywhere else.
 * Run: node scripts/bottom-lift-check.ts (Node >= 22.18).
 */
import fs from "node:fs";
import { bottomLift } from "../src/lib/client/bottomLift.ts";

let failures = 0;
function check(name: string, cond: boolean): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}

// iPhone 402 x 874 pt, as in the report.
const phone = { screenWidth: 402, screenHeight: 874, landscape: false, standalone: true };

console.log("installed app, portrait");
check("a correct viewport: no lift", bottomLift({ ...phone, probeTop: 874 }) === 0);
check("a pixel of rounding: no lift", bottomLift({ ...phone, probeTop: 875 }) === 0);
check("viewport 60pt too tall (Home shown low): lifts 60", bottomLift({ ...phone, probeTop: 934 }) === 60);
check("viewport far too tall (Home gone): lifts it all", bottomLift({ ...phone, probeTop: 1300 }) === 426);
check("rounds a fractional overshoot", bottomLift({ ...phone, probeTop: 900.4 }) === 26);
check("a window shorter than the screen (iPad split view): no lift", bottomLift({ ...phone, probeTop: 600 }) === 0);

console.log("installed app, landscape");
const land = { ...phone, landscape: true };
check("correct: no lift", bottomLift({ ...land, probeTop: 402 }) === 0);
check("too tall: lifts by the overshoot", bottomLift({ ...land, probeTop: 450 }) === 48);

console.log("never in a browser tab, never on bad input");
check("browser tab: no lift even past the screen", bottomLift({ ...phone, standalone: false, probeTop: 1300 }) === 0);
check("NaN probe: no lift", bottomLift({ ...phone, probeTop: Number.NaN }) === 0);
check("zero screen: no lift", bottomLift({ ...phone, screenWidth: 0, screenHeight: 0, probeTop: 900 }) === 0);

console.log("wiring");
const nav = fs.readFileSync("src/components/FloatingNav.tsx", "utf8");
check("both buttons add --bottom-lift to their bottom", (nav.match(/env\(safe-area-inset-bottom\) \+ var\(--bottom-lift, 0px\)/g) ?? []).length === 2);
check("a fixed bottom:0 probe is rendered", /ref=\{probe\}[^>]*fixed bottom-0/.test(nav));
for (const ev of ["\"scroll\"", "\"resize\"", "\"pageshow\"", "\"focus\"", "\"visibilitychange\""]) {
  check(`re-measured on ${ev}`, nav.includes(`addEventListener(${ev}`));
}
check("no timers in the lift", !/setTimeout|setInterval/.test(nav.slice(nav.indexOf("function useBottomLift"), nav.indexOf("const MAIN_POSITION"))));

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nall ok");
