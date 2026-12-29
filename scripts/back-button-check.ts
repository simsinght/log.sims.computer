/**
 * Offline checks for the floating Back button (src/components/BackButton.tsx,
 * src/lib/client/backButton.ts): where it shows, when Back stays in the app,
 * that it is the Home button's twin, and that it sits under the overlays.
 * Run: node scripts/back-button-check.ts (Node >= 22.18).
 */
import fs from "node:fs";
import { backButtonShown, hasInAppHistory } from "../src/lib/client/backButton.ts";

let failures = 0;
function check(name: string, cond: boolean): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}
const src = (p: string) => fs.readFileSync(p, "utf8");
const z = (re: RegExp, s: string) => Number(s.match(re)?.[1]);

console.log("where it shows");
check("not on the home, /search or /welcome", !backButtonShown("/") && !backButtonShown("/search") && !backButtonShown("/welcome"));
for (const p of ["/show/1399", "/show/1399/season/1", "/show/1399/season/1/episode/1", "/profile", "/profile/alice.bsky.social", "/profile/notes", "/history", "/lists", "/lists/abc", "/settings", "/watchlist", "/note/did:plc:x/abc", "/install", "/notifications", "/person/17419", "/activity"]) {
  check(`shown on ${p}`, backButtonShown(p));
}

console.log("back stays in the app");
check("Navigation API: an entry of ours behind", hasInAppHistory({ canGoBack: true }, { length: 1 }));
check("Navigation API: none behind (shared link, fresh launch), whatever history.length says", !hasInAppHistory({ canGoBack: false }, { length: 7 }));
check("no Navigation API: history.length > 1", hasInAppHistory(undefined, { length: 2 }) && !hasInAppHistory(undefined, { length: 1 }));
check("no canGoBack on the object: falls back", !hasInAppHistory({}, { length: 1 }));
const hook = src("src/lib/useHistoryBack.ts");
check("useHistoryBack: back when there is history, else home", /if \(hasInAppHistory\(\)\) router\.back\(\);\s*else router\.push\("\/"\);/.test(hook));

console.log("the Home button's twin");
const btn = src("src/components/BackButton.tsx");
const nav = src("src/components/FloatingNav.tsx");
const chrome = src("src/components/AppChrome.tsx");
check("same class as the main floating button", /className=\{`\$\{mainClass\}/.test(btn) && /export const mainClass = `\$\{buttonClass\} h-14 w-14/.test(nav));
check("tucks as the floating buttons do", /useTucked\(true\)/.test(btn) && /export function useTucked/.test(nav));
check("labelled Back, a button (56px >= 44pt)", /aria-label="Back"/.test(btn) && /type="button"/.test(btn));
check("left inset mirrors Home's right inset", /left: "calc\(1\.5rem \+ env\(safe-area-inset-left\)\)"/.test(btn) && /right: "calc\(1\.5rem \+ env\(safe-area-inset-right\)\)"/.test(nav));
check("clears the status bar (--sat)", /under: "calc\(var\(--sat\) \+ 32px\)"/.test(btn) && /cover: "var\(--sat\)"/.test(btn));
check("phones only, keyed by path", /const back = isPhone && backButtonShown\(pathname\)/.test(chrome) && /<BackButton key=\{pathname\} \/>/.test(chrome));
check("cover hides the wordmark", /body:has\(\[data-back-button="cover"\]\) \.app-wordmark \{\s*visibility: hidden;/.test(src("src/app/globals.css")));

console.log("stacking");
const backZ = z(/!z-\[(\d+)\]/, btn);
const stripZ = z(/\.status-strip \{[^}]*z-index: (\d+);/, src("src/app/globals.css"));
const holdZ = z(/fixed inset-0 z-\[(\d+)\]" data-hold-menu/, src("src/components/HoldMenu.tsx"));
const sheetZ = z(/sheet-backdrop fixed inset-0 z-\[(\d+)\]/, src("src/components/ui/Sheet.tsx"));
const lightZ = z(/fixed inset-0 z-\[(\d+)\]/, src("src/components/PosterLightbox.tsx"));
const profileZ = Math.max(...[...src("src/components/ProfileHeader.tsx").matchAll(/z-\[?(\d+)\]?/g)].map((m) => Number(m[1])));
check("above the page's top layers (titles z-50, profile badges)", backZ > profileZ && backZ > 50);
check("below the status strip, hold menu, sheets and the lightbox", backZ < stripZ && backZ < holdZ && backZ < sheetZ && backZ < lightZ);

console.log(failures === 0 ? "\nall back-button checks passed" : `\n${failures} back-button check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
