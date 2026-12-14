/**
 * Offline checks for the app's press feedback (src/components/PressFeedback.tsx,
 * globals.css "Press feedback"): :active turned on for iOS by one passive
 * touchstart listener; the tap highlight replaced; images in links dim on
 * press and while the tapped link's page is pending; a card dims its photo
 * for its links, never for its button; the card's quick log button grows
 * (transform only; no scale with reduced motion); text rows lift; the
 * loading skeleton is prefetched for a finger resting on a link ("auto",
 * after a short hold, cancelled by a scroll); the service worker sends a
 * request before it looks in its cache.
 * Run: node scripts/press-feedback-check.ts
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
const pf = src("src/components/PressFeedback.tsx");
const css = src("src/app/globals.css");
const sw = src("public/sw.js");
check("mounted once in the root layout", /<PressFeedback \/>/.test(src("src/app/layout.tsx")));
check(":active on iOS: a passive touchstart listener on the document", /document\.addEventListener\("touchstart", onTouchStart, \{ passive: true \}\)/.test(pf));
check("touchmove / touchend / touchcancel cancel the hold (a scroll prefetches nothing), all passive", ["touchmove", "touchend", "touchcancel"].every((t) => new RegExp(`document\\.addEventListener\\("${t}", cancelHold, \\{ passive: true \\}\\)`).test(pf)));
check("the prefetch is the loading skeleton only (auto), after a short hold", /PREFETCH_HOLD_MS = 50/.test(pf) && /router\.prefetch\(href, \{ kind: "auto" \}/.test(pf));
check("a tapped in-app link is pending until the address changes (capture click; never blocks it)", /document\.addEventListener\("click", onClick, true\)/.test(pf) && /a\.setAttribute\("data-pending", ""\)/.test(pf) && /location\.href !== pendingFrom/.test(pf) && !/preventDefault/.test(pf));
check("a click stopped on its way (the Discover hold's swallowed click) leaves nothing pending: marked from a window bubble listener", /window\.addEventListener\("click", onClickArrived\)/.test(pf) && /c\.e !== e/.test(pf));
check("the tap highlight is replaced", /html \{\s*-webkit-tap-highlight-color: transparent;/.test(css));
check("images in links dim on press and while pending; a card's photo for its links only", /a:active img,\s*a\[data-pending\] img,\s*\.press-card:has\(a:active, a\[data-pending\]\) img \{\s*filter: brightness\(0\.75\);/.test(css));
check("the quick log button grows (transform), not with reduced motion", /\.press-grow:active \{\s*transform: scale\(1\.06\);/.test(css) && /prefers-reduced-motion: reduce\) \{\s*\.press-grow:active \{\s*transform: none;/.test(css));
check("text rows lift", /\.press-row:active,\s*\.press-row\[data-pending\] \{\s*background-color: rgb\(255 255 255 \/ 0\.06\);/.test(css));
const w = src("src/components/Watching.tsx");
check("Next up card: press-card, and its log button grows instead of shrinking", /className="press-card /.test(w) && /press-grow"/.test(w) && !/active:scale-95/.test(w));
check("note rows, Activity's note line and season rows lift instead of fading", ["src/components/DiaryNotes.tsx", "src/components/OwnNotesList.tsx", "src/components/ActivityFeed.tsx", "src/components/SeasonList.tsx"].every((f) => /press-row/.test(src(f))));
check("service worker: the request goes out before the cache lookup (pages and payloads)", /const network = tryNetwork\(req\);\s*const saved = saveable \? await savedPage/.test(sw) && /const network = tryNetwork\(req\);\s*const meta = await loadMeta\(\);/.test(sw));
console.log(failures === 0 ? "\nall press-feedback checks passed" : `\n${failures} press-feedback check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
