/**
 * Browser check for the forward page push (src/components/PagePush.tsx),
 * in WebKit (Chromium if WebKit isn't installed) at iPhone size, against a
 * running local server signed in with the test account (read-only: it only
 * taps links and goes back):
 *
 *  - a link tap to a new page slides it in (one transform animation on the
 *    page wrapper) over a copy of the page it left, which moves off too, and
 *    afterwards nothing is left behind (no inline styles, no copy, page at
 *    the top);
 *  - the slide starts with the tap (an empty panel, on the page being left);
 *  - going back while a push runs removes the copy at once, and going back
 *    before the tapped page arrives takes down panel and copy and shows the
 *    page again;
 *  - back (history.back, as the iOS edge swipe) and forward animate nothing,
 *    and back puts the scroll where it was;
 *  - with reduced motion a link tap animates nothing.
 *
 * Optional: FRAMES_DIR=<dir> saves a frame sequence of one push (the
 * animation paused and stepped) and a real-time video.
 *
 * Not part of `npm test` (it needs a server and a session). Run:
 *   TVLOG_DATA_DIR=<fresh dir> next dev -H 127.0.0.1 -p 3471   (or a build with TVLOG_DEBUG_ROUTES=on)
 *   PLAYWRIGHT_DIR=<dir holding node_modules/playwright> BASE=http://127.0.0.1:3471 node scripts/page-push-pw.mjs
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.BASE ?? "http://127.0.0.1:3471";
const FRAMES_DIR = process.env.FRAMES_DIR;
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

// Records every transform animation started on the page wrapper.
const INIT = () => {
  window.__pushes = [];
  window.__copies = 0;
  window.__panels = [];
  const animate = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    const a = animate.call(this, keyframes, options);
    const fixedChild = this.parentElement === document.body && this.style.position === "fixed" && this.getAttribute("aria-hidden") === "true";
    if (fixedChild && this.inert) window.__copies++;
    // The empty panel a tap slides in before its page commits.
    if (fixedChild && !this.inert && this.style.boxShadow) window.__panels.push({ at: location.pathname, t: performance.now() });
    if (this.parentElement?.hasAttribute("data-page-push")) {
      window.__pushes.push({ at: location.pathname, keyframes: JSON.stringify(keyframes), duration: options?.duration });
    }
    return a;
  };
};

let browserType = pw.webkit;
let browser;
try {
  browser = await browserType.launch();
} catch {
  browserType = pw.chromium;
  browser = await browserType.launch();
}
console.log(`browser: ${browserType.name()}`);

const DEVICE = { viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, isMobile: browserType.name() !== "firefox", hasTouch: true };

async function signedInPage(opts = {}) {
  const context = await browser.newContext({ ...DEVICE, ...opts });
  await context.addInitScript(INIT);
  const page = await context.newPage();
  await page.goto(`${BASE}/api/auth/test-login?next=/`, { waitUntil: "load" });
  await page.waitForSelector("[data-page-push]");
  // A fresh server streams Home's rows in a little later.
  await page.waitForSelector('[data-page-push] a[href^="/show/"]', { timeout: 30_000 }).catch(() => {});
  return { context, page };
}

// A link on the current page to another page (a show, else any in-app page).
async function pickLink(page) {
  for (const sel of ['a[href^="/show/"]', 'a[href^="/person/"]', 'a[href^="/history"]', 'a[href^="/profile"]']) {
    const loc = page.locator(`[data-page-push] ${sel}`);
    const n = await loc.count();
    for (let i = 0; i < n; i++) {
      const el = loc.nth(i);
      const href = await el.getAttribute("href");
      if (href && !href.includes("#") && (await el.isVisible())) return { el, href };
    }
  }
  return null;
}

const pushes = (page) => page.evaluate(() => window.__pushes.length);
// Copies of a left page still in the document.
const copiesLeft = (page) => page.evaluate(() => [...document.body.children].filter((e) => e.style.position === "fixed" && e.getAttribute("aria-hidden") === "true" && (e.inert || e.style.boxShadow)).length);
const settle = (page) => page.waitForTimeout(700);

{
  console.log("forward / back / forward");
  const { context, page } = await signedInPage();
  await settle(page);
  check("first load: no push", (await pushes(page)) === 0);
  // Scroll a little first, so back has a position to restore.
  await page.evaluate(() => window.scrollTo(0, Math.min(300, document.documentElement.scrollHeight - innerHeight)));
  await page.waitForTimeout(200);
  const fromY = await page.evaluate(() => window.scrollY);
  const link = await pickLink(page);
  check("found a link to tap", Boolean(link));
  if (link) {
    const from = new URL(page.url()).pathname;
    await link.el.scrollIntoViewIfNeeded();
    const tapY = await page.evaluate(() => window.scrollY);
    await link.el.click();
    await page.waitForURL((u) => u.pathname !== from, { timeout: 30_000 });
    await settle(page);
    const rec = await page.evaluate(() => window.__pushes);
    check("forward tap: one push", rec.length === 1, JSON.stringify(rec));
    check("the push slides in from the right, 200-600ms", rec[0]?.keyframes.includes("translate3d(100%") && rec[0]?.duration >= 200 && rec[0]?.duration <= 600);
    const after = await page.evaluate(() => {
      const outer = document.querySelector("[data-page-push]");
      const inner = outer.firstElementChild;
      return { outer: outer.getAttribute("style"), inner: inner.getAttribute("style"), y: window.scrollY, running: inner.getAnimations().length };
    });
    check("after the push nothing is left behind", !after.outer && !after.inner && after.running === 0, JSON.stringify(after));
    check("the page left moved off with it (a copy), and the copy is gone", (await page.evaluate(() => window.__copies)) === 1 && (await copiesLeft(page)) === 0);
    const panels = await page.evaluate(() => window.__panels);
    check("the slide started with the tap, on the page being left (one panel), and nothing of it is left", panels.length === 1 && panels[0].at === from, JSON.stringify(panels));
    check("the new page starts at the top", after.y === 0, `scrollY ${after.y}`);

    await page.evaluate(() => history.back());
    await page.waitForURL((u) => u.pathname === from, { timeout: 30_000 });
    await page.waitForTimeout(1200);
    check("back: no push", (await pushes(page)) === 1);
    const backY = await page.evaluate(() => window.scrollY);
    check("back: scroll restored", Math.abs(backY - tapY) <= 4 || (fromY === 0 && backY === 0), `was ${tapY}, now ${backY}`);

    await page.evaluate(() => history.forward());
    await page.waitForURL((u) => u.pathname !== from, { timeout: 30_000 });
    await settle(page);
    check("forward (traverse): no push", (await pushes(page)) === 1);
    check("forward (traverse): no copy", (await page.evaluate(() => window.__copies)) === 1 && (await copiesLeft(page)) === 0);

    // A second push from the new page, for good measure.
    const link2 = await pickLink(page);
    if (link2) {
      const here = new URL(page.url()).pathname;
      if (link2.href !== here) {
        await link2.el.click();
        await page.waitForURL((u) => u.pathname !== here, { timeout: 30_000 });
        await settle(page);
        check("second forward tap: push", (await pushes(page)) === 2);
      }
    }
  }
  await context.close();
}

{
  console.log("back while pushing");
  const { context, page } = await signedInPage();
  await settle(page);
  const link = await pickLink(page);
  if (link) {
    const from = new URL(page.url()).pathname;
    // The page in the router cache first, so it commits within the slide
    // (a page that takes longer than the slide commits after it, when the
    // copy is already going: that is no push to go back from).
    await link.el.click();
    await page.waitForURL((u) => u.pathname !== from, { timeout: 30_000 });
    await settle(page);
    await page.evaluate(() => history.back());
    await page.waitForURL((u) => u.pathname === from, { timeout: 30_000 });
    await settle(page);
    const again = await pickLink(page);
    await again.el.click();
    // The copy, counted in the first frame after the commit.
    const during = await page
      .waitForFunction(
        (from) => (location.pathname !== from ? [...document.body.children].filter((e) => e.style.position === "fixed" && e.getAttribute("aria-hidden") === "true" && (e.inert || e.style.boxShadow)).length : false),
        from,
        { polling: "raf", timeout: 30_000 },
      )
      .then((h) => h.jsonValue());
    await page.evaluate(() => history.back());
    await page.waitForTimeout(60);
    const right = await copiesLeft(page);
    await settle(page);
    check("mid-push: the copy is there, and back removes it at once", during === 1 && right === 0 && (await copiesLeft(page)) === 0, `during ${during}, after back ${right}`);
  } else check("back while pushing: found a link", false);
  await context.close();
}

{
  console.log("back before the page arrives");
  const { context, page } = await signedInPage();
  await settle(page);
  // One page in first, so back stays in the app.
  const first = await pickLink(page);
  if (first) {
    const home = new URL(page.url()).pathname;
    await first.el.click();
    await page.waitForURL((u) => u.pathname !== home, { timeout: 30_000 });
    await settle(page);
  }
  // The page's request answers late, so the tap's slide is still waiting for it.
  await page.route(() => true, async (route) => {
    if (route.request().headers()["rsc"] && !route.request().headers()["next-router-prefetch"]) await new Promise((r) => setTimeout(r, 2000));
    await route.continue().catch(() => {});
  });
  const link = await pickLink(page);
  if (link) {
    const from = new URL(page.url()).pathname;
    await link.el.click();
    await page.waitForTimeout(150);
    const during = await copiesLeft(page);
    const hidden = await page.evaluate(() => getComputedStyle(document.querySelector("[data-page-push]").firstElementChild).visibility);
    const here = await page.evaluate(() => location.pathname);
    await page.evaluate(() => history.back());
    await page.waitForTimeout(60);
    const right = await copiesLeft(page);
    const shown = await page.evaluate(() => getComputedStyle(document.querySelector("[data-page-push]").firstElementChild).visibility);
    check("before the page commits: panel and copy up, the page hidden under them", during === 2 && hidden === "hidden" && here === from, `during ${during}, ${hidden}, ${from} -> ${here}`);
    check("back then: panel and copy gone at once, the page shown again", right === 0 && shown === "visible", `after back ${right}, ${shown}`);
    await page.waitForTimeout(2500);
    check("and nothing comes back later", (await copiesLeft(page)) === 0);
  } else check("back before the page arrives: found a link", false);
  await context.close();
}

{
  console.log("reduced motion");
  const { context, page } = await signedInPage({ reducedMotion: "reduce" });
  await settle(page);
  const link = await pickLink(page);
  if (link) {
    const from = new URL(page.url()).pathname;
    await link.el.click();
    await page.waitForURL((u) => u.pathname !== from, { timeout: 30_000 });
    await settle(page);
    check("reduced motion: no push, no copy, no panel", (await pushes(page)) === 0 && (await page.evaluate(() => window.__copies + window.__panels.length)) === 0);
  } else check("reduced motion: found a link", false);
  await context.close();
}

if (FRAMES_DIR) {
  console.log(`frames -> ${FRAMES_DIR}`);
  fs.mkdirSync(FRAMES_DIR, { recursive: true });
  const { context, page } = await signedInPage({ recordVideo: { dir: FRAMES_DIR, size: { width: 402, height: 874 } } });
  await settle(page);
  // Warm the target first (back again), so the recorded push is a cached,
  // instant one, as most taps are.
  const link = await pickLink(page);
  if (link) {
    const from = new URL(page.url()).pathname;
    await link.el.click();
    await page.waitForURL((u) => u.pathname !== from, { timeout: 30_000 });
    await settle(page);
    await page.evaluate(() => history.back());
    await page.waitForURL((u) => u.pathname === from);
    await page.waitForTimeout(1000);
    await page.screenshot({ path: path.join(FRAMES_DIR, "frame-before.png") });
    // Real time, for the video.
    const again = await pickLink(page);
    await again.el.click();
    await page.waitForURL((u) => u.pathname !== from);
    await page.waitForTimeout(1000);
    await page.evaluate(() => history.back());
    await page.waitForURL((u) => u.pathname === from);
    await page.waitForTimeout(1000);
    // Stepped: pause the push as it starts and step through it.
    await page.evaluate(() => {
      const outer = document.querySelector("[data-page-push]");
      const inner = outer.firstElementChild;
      const orig = inner.animate.bind(inner);
      inner.animate = (k, o) => {
        const a = orig(k, o);
        a.pause();
        window.__held = a;
        return a;
      };
    });
    const third = await pickLink(page);
    await third.el.click();
    await page.waitForFunction(() => Boolean(window.__held), null, { timeout: 30_000 });
    for (const t of [0, 60, 120, 180, 240, 300, 360, 450]) {
      await page.evaluate((ms) => {
        window.__held.currentTime = ms;
      }, t);
      await page.waitForTimeout(60);
      await page.screenshot({ path: path.join(FRAMES_DIR, `frame-${String(t).padStart(3, "0")}ms.png`) });
    }
    await page.evaluate(() => window.__held.finish());
    await page.waitForTimeout(800);
    await page.screenshot({ path: path.join(FRAMES_DIR, "frame-after.png") });
  }
  const video = page.video();
  await context.close();
  if (video) {
    const p = await video.path();
    fs.renameSync(p, path.join(FRAMES_DIR, "push.webm"));
  }
}

await browser.close();
console.log(failures === 0 ? "\nall page-push browser checks passed" : `\n${failures} page-push browser check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
