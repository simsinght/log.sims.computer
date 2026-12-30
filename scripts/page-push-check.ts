/**
 * Offline checks for the forward page push (src/components/PagePush.tsx):
 * one switch; mounted once around the pages (header and floating buttons
 * stay outside it); push only (pushState to a new path, #hash or not,
 * cleared by popstate), started by the tap itself (pushOnTap: the old
 * page's copy moves off and an empty panel slides in; the page joins the
 * slide when it commits; called off by back, a failed navigation or a
 * commit that isn't it); skipped with reduced motion, where unsupported,
 * mid-scroll or under a sheet; a scroll mid-slide keeps the box sized; short; everything put back when it ends; TitleSwitch waits
 * for the end before measuring against the header. The page being left: a
 * static, inert, capped copy taken in that pushState, used only if what it
 * copied has left the document, moved left and dimmed under the new page
 * (opaque, with an edge shadow), and never left behind.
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
check("push only: pushState patched, popstate clears", /h\.pushState = ours;/.test(pp) && /window\.addEventListener\("popstate", onPop\)/.test(pp) && /const onPop = \(\) => \{\s*pushedTo = null;[^}]*\};\s*window\.addEventListener\("popstate"/.test(pp));
check("no animation for same-path pushes (#hash within the page); a #hash on another page is a push", !/!to\.hash/.test(pp) && /to\.origin === window\.location\.origin && !samePath\(to\.pathname, window\.location\.pathname\)/.test(pp));
check("a scroll mid-slide keeps the box at the bottom of the screen; listener removed at the end", /window\.addEventListener\("scroll", onScroll, \{ passive: true \}\)/.test(pp) && /window\.removeEventListener\("scroll", onScroll\)/.test(pp));
check("skipped with reduced motion", /prefers-reduced-motion: reduce\)"\)\.matches\) return callOff\(\);/.test(pp) && /!window\.matchMedia\("\(prefers-reduced-motion: reduce\)"\)\.matches/.test(pp));
check("skipped with a mouse or trackpad (desktop): at the tap, on the Back pop and at the commit", /const NO_SLIDE = "\(hover: hover\) and \(pointer: fine\)";/.test(pp) && /!window\.matchMedia\(NO_SLIDE\)\.matches &&/.test(pp) && /if \(window\.matchMedia\(NO_SLIDE\)\.matches\) return callOff\(\);/.test(pp));
check("skipped where unsupported", /typeof el\.animate !== "function" \|\| !CSS\.supports\("overflow", "clip"\)/.test(pp));
check("skipped off the top (unless the tap started it) or under a scroll lock", /\(!e && window\.scrollY > 1\) \|\| document\.body\.style\.position === "fixed"\) return callOff\(\);/.test(pp));
check("runs in the layout phase (before paint, after Next's scroll to top)", /useLayoutEffect\(\(\) => \{\s*if \(!PAGE_PUSH \|\| shown\.current === pathname\) return;/.test(pp));
check("about half a second at most (200-600ms), transform only", (() => {
  const ms = Number(pp.match(/PAGE_PUSH_MS = (\d+)/)?.[1]);
  return ms >= 200 && ms <= 600 && /translate3d\(100%, 0, 0\)/.test(pp);
})());
check("everything put back at the end, and when cut short", /anim\.onfinish = end;\s*anim\.oncancel = end;/.test(pp) && /el\.style\.height = "";/.test(pp) && /anim\.cancel\(\);\s*end\(\);/.test(pp));
check("titles pulled into the header stay above it mid-push; hero pages keep the wordmark on top", /if \(!el\.querySelector\("\.hero-under-header"\)\) \{\s*el\.style\.position = "relative";\s*el\.style\.zIndex = "41";/.test(pp) && /el\.style\.zIndex = "";/.test(pp));
check("TitleSwitch: no measuring mid-push, measures again at the end", /if \(pagePushing\(\)\) return;/.test(ts) && /window\.addEventListener\(PAGE_PUSH_END, measure\)/.test(ts));
check("old page: copied in pushState only when the push may animate (and the tap didn't already)", /pushedTo = to\.pathname;[\s\S]{0,120}if \(!early && el && !NO_PUSH\.has\(to\.pathname\) && canAnimate\(el\)\) leaving = copyPage\(el\);/.test(pp));
check("old page copy: inert, hidden from assistive tech, no pointer events, fixed under the page", /box\.inert = true;/.test(pp) && /box\.setAttribute\("aria-hidden", "true"\)/.test(pp) && /position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:0;/.test(pp) && /insertBefore\(copy, o\)/.test(pp));
check("old page copy: capped, only what's on screen, no ids or body:has hooks", /COPY_MAX_ELEMENTS = \d+/.test(pp) && /if \(r\.top >= vh\) continue;/.test(pp) && /removeAttribute\("id"\)/.test(pp) && /classList\.remove\("hero-under-header"\)/.test(pp) && /removeAttribute\("data-floating-nav"\)/.test(pp));
check("old page copy: used only if what it copied has left the document", /snap\.sources\.every\(\(n\) => !n\.isConnected\)/.test(pp));
check("old page copy: moves left and dims, same length and ease", /translate3d\(\$\{LEAVE_SHIFT\}, 0, 0\)`, opacity: LEAVE_OPACITY/.test(pp) && /\{ duration: PAGE_PUSH_MS, easing: EASING, fill: "forwards" \}/.test(pp));
check("old page copy: removed at the end, when cut short, on popstate, and by a failsafe", /const end = \(\) => \{[\s\S]{0,200}removeCopy\(\);/.test(pp) && /const onPop = \(\) => \{\s*pushedTo = null;\s*leaving = null;\s*cancelEarly\(\);\s*dropCopy\.current\(\);/.test(pp) && /failsafe = window\.setTimeout\(end, PAGE_PUSH_MS \+ \d+\)/.test(pp));
check("new page: opaque with an edge shadow while it slides, put back after", /el\.style\.background = "var\(--background\)";/.test(pp) && /el\.style\.boxShadow = EDGE_SHADOW;/.test(pp) && /el\.style\.background = "";/.test(pp) && /el\.style\.boxShadow = "";/.test(pp) && /EDGE_SHADOW = "[^"]*rgb\(0 0 0 \/ [\d.]+\)"/.test(pp));
check("push on tap: PressFeedback starts it with the tap, after the hold", /noteNavTap\(\);[\s\S]{0,120}pushOnTap\(a\.href\);/.test(src("src/components/PressFeedback.tsx")));
check("push on tap: not for the same path, /search, reduced motion or a locked page", /samePath\(to\.pathname, window\.location\.pathname\) \|\| NO_PUSH\.has\(to\.pathname\)\) return;/.test(pp) && /if \(!canAnimate\(el\)\) return;/.test(pp));
check("push on tap: the old page swapped for its moving copy, an empty page-coloured panel with the edge slides in over the whole screen, header band included", /el\.style\.visibility = "hidden";/.test(pp) && /position:fixed;inset:0;background:var\(--background\);box-shadow:\$\{EDGE_SHADOW\}/.test(pp) && /panel\.animate\(SLIDE_IN/.test(pp));
check("push on tap: the committed page carries on the panel's slide (same start), the panel goes", /anim\.startTime = e\.slide\.startTime/.test(pp) && /e\.panel\.remove\(\);/.test(pp) && /el\.style\.visibility = "";/.test(pp));
check("push on tap: called off on popstate, pageshow, unmount, a commit that isn't it, and after EARLY_MAX_MS", /window\.addEventListener\("pageshow", cancelEarly\)/.test(pp) && /failsafe: window\.setTimeout\(cancelEarly, EARLY_MAX_MS\)/.test(pp) && /return callOff\(\);/.test(pp) && /cancelEarly\(\);\s*mountedWrapper = null;/.test(pp));
console.log(failures === 0 ? "\nall page-push checks passed" : `\n${failures} page-push check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
