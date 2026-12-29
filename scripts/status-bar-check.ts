/**
 * Offline checks for the status bar (globals.css "The status bar",
 * src/components/StatusBarStrip.tsx): the installed app draws under the
 * status bar; the header keeps clear of it; hero images run up behind it;
 * one frosted strip, no taps, above the page and below the overlays.
 * In a browser: scripts/status-bar-pw.mjs (needs a server).
 * Run: node scripts/status-bar-check.ts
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
const layout = src("src/app/layout.tsx");
const css = src("src/app/globals.css");
const strip = src("src/components/StatusBarStrip.tsx");
const z = (re: RegExp, s: string) => Number(s.match(re)?.[1]);

check("black-translucent status bar, viewport-fit cover", /statusBarStyle: "black-translucent"/.test(layout) && /viewportFit: "cover"/.test(layout));
check("the strip is mounted once; the old opaque edge box is gone", /<StatusBarStrip \/>/.test(layout) && !/top-edge-strip/.test(layout + css));
check("--sat is the top inset; the header is padded by it", /--sat: env\(safe-area-inset-top, 0px\);/.test(css) && /\.app-header \{\s*padding-top: var\(--sat\);/.test(css));
check("hero images grow up into the inset, the rest stays put", /\.hero-under-header \{\s*box-sizing: content-box;\s*margin-top: calc\(-3\.5rem - var\(--sat\)\);\s*padding-top: var\(--sat\);/.test(css));
check("one strip as tall as the inset: frosted (both prefixes), no taps", /\.status-strip \{[^}]*height: var\(--sat\);[^}]*pointer-events: none;[^}]*-webkit-backdrop-filter: blur[^}]*backdrop-filter: blur/.test(css));
check("on a hero page it shows only once scrolled", /body:has\(\.hero-under-header\) \.status-strip:not\(\[data-scrolled\]\) \{\s*opacity: 0;/.test(css) && /toggleAttribute\("data-scrolled", window\.scrollY > 8\)/.test(strip) && /\{ passive: true \}/.test(strip));
const stripZ = z(/\.status-strip \{[^}]*z-index: (\d+);/, css);
const holdZ = z(/fixed inset-0 z-\[(\d+)\]" data-hold-menu/, src("src/components/HoldMenu.tsx"));
const sheetZ = z(/sheet-backdrop fixed inset-0 z-\[(\d+)\]/, src("src/components/ui/Sheet.tsx"));
const lightZ = z(/fixed inset-0 z-\[(\d+)\]/, src("src/components/PosterLightbox.tsx"));
const profileZ = Math.max(...[...src("src/components/ProfileHeader.tsx").matchAll(/z-\[?(\d+)\]?/g)].map((m) => Number(m[1])));
check("above the page's own top layers (titles, profile badges)", stripZ > 50 && stripZ > profileZ);
check("below the hold menu's dim, sheets and the lightbox", stripZ < holdZ && stripZ < sheetZ && stripZ < lightZ);
console.log(failures === 0 ? "\nall status-bar checks passed" : `\n${failures} status-bar check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
