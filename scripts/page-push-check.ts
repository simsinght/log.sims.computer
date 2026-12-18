/**
 * Offline checks for the forward page push (src/components/PagePush.tsx):
 * one switch; mounted once around the pages (header and floating buttons
 * stay outside it); push only (pushState to a new path, cleared by
 * popstate); skipped with reduced motion, where unsupported, mid-scroll or
 * under a sheet; short; everything put back when it ends; TitleSwitch waits
 * for the end before measuring against the header.
 * The in-browser behaviour: scripts/page-push-pw.mjs (needs a server).
 * Run: node scripts/page-push-check.ts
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
const src = (p: string) => fs.readFileSync(p, "utf8");
const pp = src("src/components/PagePush.tsx");
const layout = src("src/app/layout.tsx");
const ts = src("src/components/TitleSwitch.tsx");

check("one exported switch", /export const PAGE_PUSH = (true|false);/.test(pp));
check("switch off: the pages render bare, no listeners", /if \(!PAGE_PUSH\) return <>\{children\}<\/>;/.test(pp) && (pp.match(/if \(!PAGE_PUSH/g) ?? []).length >= 3);
check("wraps the pages once in the root layout; AppChrome stays outside", /<PagePush>\{children\}<\/PagePush>/.test(layout) && layout.indexOf("<AppChrome") < layout.indexOf("<PagePush>"));
check("push only: pushState patched, popstate clears", /h\.pushState = ours;/.test(pp) && /window\.addEventListener\("popstate", onPop\)/.test(pp) && /pushedTo = null;\s*\};\s*window\.addEventListener\("popstate"/.test(pp));
check("no animation for #hash links or same-path pushes", /!to\.hash/.test(pp) && /!samePath\(to\.pathname, window\.location\.pathname\)/.test(pp));
check("skipped with reduced motion", /prefers-reduced-motion: reduce\)"\)\.matches\) return;/.test(pp));
check("skipped where unsupported", /typeof el\.animate !== "function" \|\| !CSS\.supports\("overflow", "clip"\)/.test(pp));
check("skipped off the top or under a scroll lock", /window\.scrollY > 1 \|\| document\.body\.style\.position === "fixed"/.test(pp));
check("runs in the layout phase (before paint, after Next's scroll to top)", /useLayoutEffect\(\(\) => \{\s*if \(!PAGE_PUSH \|\| shown\.current === pathname\) return;/.test(pp));
check("about half a second at most (200-600ms), transform only", (() => {
  const ms = Number(pp.match(/PAGE_PUSH_MS = (\d+)/)?.[1]);
  return ms >= 200 && ms <= 600 && /translate3d\(100%, 0, 0\)/.test(pp);
})());
check("everything put back at the end, and when cut short", /anim\.onfinish = end;\s*anim\.oncancel = end;/.test(pp) && /el\.style\.height = "";/.test(pp) && /anim\.cancel\(\);\s*end\(\);/.test(pp));
check("titles pulled into the header stay above it mid-push; hero pages keep the wordmark on top", /if \(!el\.querySelector\("\.hero-under-header"\)\) \{\s*el\.style\.position = "relative";\s*el\.style\.zIndex = "41";/.test(pp) && /el\.style\.zIndex = "";/.test(pp));
check("TitleSwitch: no measuring mid-push, measures again at the end", /if \(pagePushing\(\)\) return;/.test(ts) && /window\.addEventListener\(PAGE_PUSH_END, measure\)/.test(ts));
console.log(failures === 0 ? "\nall page-push checks passed" : `\n${failures} page-push check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
