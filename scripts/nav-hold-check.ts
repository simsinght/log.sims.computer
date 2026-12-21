/**
 * Offline checks for the navigation hold (src/components/NavHold.tsx): a
 * tapped page keeps the current page on screen until its content is in
 * (up to NAV_HOLD_MS), then commits directly; its skeleton shows only past
 * the hold. Every loading.tsx skeleton (not /search's empty one) and the
 * skeletons pages stream their main rows behind hold; only taps hold
 * (PressFeedback); never on the server, during hydration, or on
 * back/forward; the hold ends when a page commits; the new page's
 * on-screen images load (and, cached, decode) for its first frame.
 * Run: node scripts/nav-hold-check.ts
 */
import fs from "node:fs";
import path from "node:path";

let failures = 0;
function check(name: string, cond: boolean): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}
const src = (p: string) => fs.readFileSync(p, "utf8");
const nh = src("src/components/NavHold.tsx");
const layout = src("src/app/layout.tsx");

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
}
const loadings = walk("src/app").filter((f) => f.endsWith("loading.tsx"));
const missing = loadings.filter((f) => !f.includes(`${path.sep}search${path.sep}`) && !/<Page[^>]*>\s*<NavHold \/>/.test(src(f)));
check(`every loading.tsx skeleton holds first (${loadings.length - 1} of them)`, loadings.length > 10 && missing.length === 0);
if (missing.length) console.log(`       missing: ${missing.join(", ")}`);
check("/search's loading stays empty and never holds", !/NavHold/.test(src("src/app/search/loading.tsx")));
const held = ["src/app/history/page.tsx", "src/app/profile/page.tsx", "src/app/profile/[actor]/page.tsx", "src/app/profile/[actor]/history/page.tsx", "src/app/profile/notes/page.tsx"];
check("pages' own row/list skeletons hold too (HeldFallback)", held.every((f) => /fallback=\{<HeldFallback>/.test(src(f))));
check("the hold: between half a second and 1.2s", (() => {
  const ms = Number(nh.match(/NAV_HOLD_MS = (\d+)/)?.[1]);
  return ms >= 500 && ms <= 1200;
})());
check("never on the server, while hydrating (useClientRender), on back/forward, without a tap, or past the hold", /if \(!clientRender \|\| !ready \|\| traversing \|\| !gate\) return null;\s*if \(performance\.now\(\) >= gateEnds\) return null;\s*use\(gate\);/.test(nh));
check("only a tap starts a hold", /export function noteNavTap\(\): void \{[\s\S]{0,200}gate = new Promise/.test(nh) && (nh.match(/gate = new Promise/g) ?? []).length === 1 && /noteNavTap\(\);/.test(src("src/components/PressFeedback.tsx")));
check("ready only after hydration; popstate marks a traversal", /useEffect\(\(\) => \{\s*ready = true;/.test(nh) && /window\.addEventListener\("popstate", onPop\)/.test(nh));
check("a commit (new path or query) ends the hold", /useLayoutEffect\(\(\) => \{\s*traversing = false;\s*gate = null;[\s\S]{0,80}\}, \[pathname, search\]\);/.test(nh));
check("mounted once in the root layout, inside Suspense (useSearchParams)", /<Suspense fallback=\{null\}>\s*<NavHoldRoot \/>\s*<\/Suspense>/.test(layout));
check("first frame: on-screen lazy images go eager, cached ones decode sync", /img\.loading = "eager"/.test(nh) && /img\.decoding === "async" && img\.complete\) img\.decoding = "sync"/.test(nh));
console.log(failures === 0 ? "\nall nav-hold checks passed" : `\n${failures} nav-hold check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
