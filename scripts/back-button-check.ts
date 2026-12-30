/**
 * Offline checks for the floating Back button (src/components/BackButton.tsx,
 * src/lib/client/backButton.ts): where it shows, when Back stays in the app,
 * that it is the Home button's twin, and that it sits under the overlays.
 * Run: node scripts/back-button-check.ts (Node >= 22.18).
 */
import fs from "node:fs";
import { backButtonShown, hasInAppHistory } from "../src/lib/client/backButton.ts";
import { TVLOG_FROM, TVLOG_IDX, entryFrom, entryIndex, stampPush, stampReplace } from "../src/lib/client/historyIndex.ts";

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
check("not on the home, /search, /welcome or /install", !backButtonShown("/") && !backButtonShown("/search") && !backButtonShown("/welcome") && !backButtonShown("/install"));
for (const p of ["/show/1399", "/show/1399/season/1", "/show/1399/season/1/episode/1", "/profile", "/profile/alice.bsky.social", "/profile/notes", "/history", "/lists", "/lists/abc", "/settings", "/watchlist", "/note/did:plc:x/abc", "/notifications", "/person/17419", "/activity"]) {
  check(`shown on ${p}`, backButtonShown(p));
}

console.log("back stays in the app");
// Next's own state on each entry; ours rides along.
const nextState = (tree: string) => ({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: tree });
const first = stampReplace(nextState("home"), { [TVLOG_IDX]: 0 });
check("first entry: index 0, nothing of ours behind", entryIndex(first) === 0 && !hasInAppHistory(first) && entryFrom(first) === null);
const second = stampPush(nextState("show"), first, "/");
check("a push: one more, from the page it left; Next's keys kept", entryIndex(second) === 1 && entryFrom(second) === "/" && hasInAppHistory(second) && (second as { __NA?: boolean }).__NA === true);
const third = stampPush(nextState("season"), second, "/show/1");
check("another push", entryIndex(third) === 2 && entryFrom(third) === "/show/1");
const replaced = stampReplace(nextState("season-refreshed"), third);
check("Next's replace (fresh object) keeps the stamp", entryIndex(replaced) === 2 && entryFrom(replaced) === "/show/1" && (replaced as { __PRIVATE_NEXTJS_INTERNALS_TREE?: string }).__PRIVATE_NEXTJS_INTERNALS_TREE === "season-refreshed");
check("back/forward: the entry carries its own stamp (no counting)", hasInAppHistory(second) && !hasInAppHistory(first));
check("no stamp (a page opened directly, before install): no history of ours", !hasInAppHistory(null) && !hasInAppHistory({ __NA: true }) && !hasInAppHistory({ [TVLOG_IDX]: -1 }) && !hasInAppHistory({ [TVLOG_IDX]: "3" }));
check("a replace with no stamp yet stays as Next wrote it", stampReplace(nextState("x"), null) !== null && entryIndex(stampReplace(nextState("x"), null)) === null);
check("from is a path only", entryFrom({ [TVLOG_IDX]: 1, [TVLOG_FROM]: "https://evil.example/" }) === null);
const hook = src("src/lib/useHistoryBack.ts");
check("useHistoryBack: a real back when there is history, else home in place (replace)", /if \(hasInAppHistory\(state\)\) \{[^}]*router\.back\(\);/.test(hook) && /router\.replace\("\/"\);/.test(hook) && !/router\.push/.test(hook));
check("the pop is asked for only by the button", /useHistoryBack\(\{ pop: true \}\)/.test(src("src/components/BackButton.tsx")) && !/pop: true/.test(src("src/components/SearchOverlay.tsx")));
check("installed from AppChrome (home included)", /useEffect\(\(\) => installHistoryIndex\(\), \[\]\)/.test(src("src/components/AppChrome.tsx")));
const push = src("src/components/PagePush.tsx");
check("pop: one-shot, dropped by a push, a forward tap, a second popstate, a failsafe", /if \(pop && !pop\.popped\) pop\.popped = true;\s*else dropPop\(\);/.test(push) && /\/\/ A push is never the page a pop waits for\.\s*dropPop\(\);/.test(push) && /if \(!PAGE_PUSH \|\| !mountedWrapper\) return;\s*dropPop\(\);/.test(push) && /failsafe: window\.setTimeout\(dropPop, EARLY_MAX_MS\)/.test(push));
check("pop: consumed by the next commit, animated only on its own destination", /const p = pop;\s*pop = null;/.test(push) && /p\.popped && samePath\(p\.to, pathname\)/.test(push));
check("pop: no reduced motion (canAnimate)", /if \(!canAnimate\(el\)\) return;\s*cancelEarly\(\);\s*let copy/.test(push));

console.log("the corner button's twin");
const btn = src("src/components/BackButton.tsx");
const nav = src("src/components/FloatingNav.tsx");
const chrome = src("src/components/AppChrome.tsx");
check("same class as the corner floating button (40px disc, 48px tap ring)", /className=\{`\$\{cornerClass\}/.test(btn) && /export const cornerClass = `\$\{buttonClass\} h-10 w-10 before:absolute before:-inset-1/.test(nav));
check("tucks as the floating buttons do", /useTucked\(true\)/.test(btn) && /export function useTucked/.test(nav));
check("labelled Back, a button (48px ring >= 44pt)", /aria-label="Back"/.test(btn) && /type="button"/.test(btn));
check("left edge on the wordmark's (the header's 1rem gutter)", /left: "1rem"/.test(btn) && /container mx-auto flex h-14 max-w-3xl items-center gap-3 px-4/.test(src("src/components/AppHeader.tsx")));
check("clears the status bar (--sat)", /under: "calc\(var\(--sat\) \+ 30px\)"/.test(btn) && /cover: "calc\(var\(--sat\) \+ 8px\)"/.test(btn));
check("phones only, keyed by path", /const back = isPhone && backButtonShown\(pathname\)/.test(chrome) && /<BackButton key=\{`back:\$\{pathname\}`\} \/>/.test(chrome));
// FloatingNav is its sibling, also keyed by path: the same key left the old
// page's Home/Settings on the next page (stacked over /history's bar).
check("its key differs from FloatingNav's", /<FloatingNav key=\{`nav:\$\{pathname\}`\}/.test(chrome));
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
