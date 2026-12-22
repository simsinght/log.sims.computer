/**
 * Offline checks for drag to choose in the hold menu (src/lib/holdDrag.ts,
 * src/components/HoldMenu.tsx): the rule for when a lift picks a row, and
 * that every caller (Discover posters, Next up cards, hold to copy) puts the
 * touch guard on what it holds. No browser; the gesture itself is driven
 * with Playwright separately. Run: node scripts/hold-drag-check.ts.
 */
import fs from "node:fs";
import { DRAG_ARM_PX, createDragPick } from "../src/lib/holdDrag.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

console.log("the pick rule");
check("arms at 10 px", DRAG_ARM_PX === 10);
{
  // Finger on the card, the menu below it: slide down onto row 1, lift.
  const p = createDragPick({ x: 100, y: 100 }, null);
  check("over the card: nothing lit", p.move(100, 120, null) === null);
  check("onto a row: lit", p.move(100, 180, 1) === 1);
  check("off it again: nothing lit", p.move(300, 180, null) === null);
  check("back on another row: lit", p.move(100, 230, 2) === 2);
  check("lift on it: picked", p.lift(2) === 2);
}
{
  const p = createDragPick({ x: 100, y: 100 }, null);
  p.move(100, 180, 1);
  check("lift outside every row: nothing picked (the menu stays)", p.lift(null) === null);
}
{
  const p = createDragPick({ x: 100, y: 100 }, null);
  check("lift without any move: nothing picked", p.lift(null) === null && p.lift(0) === null);
}
{
  // The menu opened right under the finger (row 0 there).
  const p = createDragPick({ x: 100, y: 100 }, 0);
  check("opened under the finger: a twitch lights nothing", p.move(103, 104, 0) === null);
  check("…and a lift there picks nothing", p.lift(0) === null);
  const q = createDragPick({ x: 100, y: 100 }, 0);
  check(`…until it has moved ${DRAG_ARM_PX} px`, q.move(100, 110, 0) === 0 && q.lift(0) === 0);
  const r = createDragPick({ x: 100, y: 100 }, 0);
  r.move(100, 102, null);
  check("…or left the row and come back onto one", r.move(100, 103, 1) === 1 && r.lift(1) === 1);
}
{
  // No opening point (a Discover poster): the first move stands in for it.
  const p = createDragPick(null);
  check("no origin: the first move is the origin", p.move(50, 50, null) === null && p.move(52, 53, null) === null);
  check("…a row entered from outside arms it", p.move(54, 56, 0) === 0 && p.lift(0) === 0);
  const q = createDragPick(null);
  check("no origin, starting on a row: a small move doesn't pick", q.move(50, 50, 0) === null && q.lift(0) === null);
}

console.log("wiring");
{
  const src = (p: string) => fs.readFileSync(p, "utf8");
  const menu = src("src/components/HoldMenu.tsx");
  check("HoldMenu: a held menu locks the page and listens to the drag (non-passive touchmove)", /useScrollLock\(held\)/.test(menu) && /addEventListener\("touchmove", onMove, \{ passive: false \}\)/.test(menu));
  check("HoldMenu: a pick is the row's own click", /rows\(\)\[chosen\]\?\.click\(\)/.test(menu));
  check("HoldMenu: the drag highlight is the press highlight", /active:bg-white\/\[0\.12\] data-\[drag-hover\]:bg-white\/\[0\.12\]/.test(menu));
  check("HoldMenu: the guard cancels moves only while a held menu is open", /heldMenus > 0 && e\.cancelable\) e\.preventDefault\(\)/.test(menu) && /"touchmove", guardMove, \{ passive: false \}/.test(menu));
  check("Next up cards carry the guard", /ref: holdTouchGuard/.test(src("src/components/NextUpMenu.tsx")));
  check("hold to copy carries the guard (and ClampedText keeps its own ref)", /ref: holdTouchGuard/.test(src("src/components/CopyHold.tsx")) && /holdTouchGuard\(el\)/.test(src("src/components/ClampedText.tsx")));
  check("the Discover row carries the guard", /holdTouchGuard\(row\)/.test(src("src/components/DiscoverRow.tsx")));
}

if (failures > 0) {
  console.log(`\n${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\nall hold-drag checks passed");
