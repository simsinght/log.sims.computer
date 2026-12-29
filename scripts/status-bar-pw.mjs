/**
 * Browser check for the status bar (globals.css "The status bar",
 * src/components/StatusBarStrip.tsx), in WebKit at iPhone size against a
 * running local server signed in with the test account (read-only). A
 * desktop browser has no status bar, so it stands in for one: --sat (the
 * top safe-area inset) is set to 62px, as on a 402x874 iPhone.
 *
 *  - a hero page (a show) at the top: the picture starts at y=0, the
 *    wordmark sits below the inset, the strip is hidden;
 *  - the same page scrolled: the strip shows (frosted: backdrop-filter);
 *  - a list page (/history): content starts below header + inset; scrolled,
 *    the strip shows, above the page and below a sheet.
 *
 * Optional: SHOTS_DIR=<dir> saves screenshots. Not part of `npm test`. Run:
 *   PLAYWRIGHT_DIR=<dir holding node_modules/playwright> BASE=http://127.0.0.1:<port> node scripts/status-bar-pw.mjs
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.BASE ?? "http://127.0.0.1:3471";
const SHOTS = process.env.SHOTS_DIR;
const SAT = 62;
const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR ?? process.cwd(), "noop.js"));
const pw = require("playwright");

let failures = 0;
function check(name, cond, extra = "") {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${extra ? `  (${extra})` : ""}`);
  }
}
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const shot = (page, name) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${name}.png`) }) : null);

const browser = await pw.webkit.launch();
const context = await browser.newContext({ viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
await context.addInitScript((sat) => {
  document.addEventListener("DOMContentLoaded", () => document.documentElement.style.setProperty("--sat", `${sat}px`));
}, SAT);
const page = await context.newPage();
await page.goto(`${BASE}/api/auth/test-login?next=/`);
await page.waitForSelector('a[href^="/show/"]', { timeout: 30_000 });

// The first load can still be settling (a refresh of its own): try again.
async function go(url) {
  for (let i = 0; ; i++) {
    try {
      return await page.goto(url);
    } catch (err) {
      if (i >= 3 || !/interrupted/.test(String(err))) throw err;
      await page.waitForTimeout(1000);
    }
  }
}

const strip = () =>
  page.evaluate(() => {
    const el = document.querySelector(".status-strip");
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return { top: r.top, height: r.height, opacity: Number(cs.opacity), blur: cs.webkitBackdropFilter || cs.backdropFilter, z: Number(cs.zIndex), events: cs.pointerEvents };
  });

console.log("hero page");
const href = await page.locator('a[href^="/show/"]').first().getAttribute("href");
await go(`${BASE}${href}`);
await page.waitForSelector(".hero-under-header", { timeout: 30_000 });
await page.waitForTimeout(800);
const hero = await page.evaluate(() => {
  const h = document.querySelector(".hero-under-header").getBoundingClientRect();
  const w = document.querySelector(".app-wordmark").getBoundingClientRect();
  return { heroTop: h.top, wordTop: w.top };
});
check("the picture starts at the top edge", Math.abs(hero.heroTop) <= 1, JSON.stringify(hero));
check("the wordmark sits below the inset", hero.wordTop >= SAT, JSON.stringify(hero));
let s = await strip();
check("one strip, as tall as the inset, frosted, no taps", s.top === 0 && s.height === SAT && /blur/.test(s.blur) && s.events === "none", JSON.stringify(s));
await page.waitForTimeout(300);
s = await strip();
check("hero at rest: strip hidden", s.opacity === 0, `opacity ${s.opacity}`);
await shot(page, "hero-top");
await page.evaluate(() => window.scrollTo(0, 400));
await page.waitForTimeout(500);
s = await strip();
check("hero scrolled: strip shows", s.opacity === 1, `opacity ${s.opacity}`);
await shot(page, "hero-scrolled");

console.log("list page");
await go(`${BASE}/history`);
await page.waitForSelector(".app-header", { timeout: 30_000 });
await page.waitForTimeout(1500);
const list = await page.evaluate(() => ({ header: document.querySelector(".app-header").getBoundingClientRect().bottom }));
check("list page: the header ends below inset + row", list.header >= SAT + 56 - 1, JSON.stringify(list));
s = await strip();
check("list page at rest: strip shows", s.opacity === 1, `opacity ${s.opacity}`);
await shot(page, "list-top");
await page.evaluate(() => window.scrollTo(0, 600));
await page.waitForTimeout(500);
check("list page scrolled: strip still shows", (await strip()).opacity === 1);
await shot(page, "list-scrolled");
const covered = await page.evaluate((sat) => {
  const el = document.elementFromPoint(200, sat / 2);
  return el?.closest(".status-strip") ? "strip" : el?.tagName;
}, SAT);
check("taps pass through the strip", covered !== "strip", covered);

await browser.close();
console.log(failures === 0 ? "\nall status-bar browser checks passed" : `\n${failures} status-bar browser check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
