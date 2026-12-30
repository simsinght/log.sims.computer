/**
 * Browser check for the log sheet with the on-screen keyboard up
 * (src/components/LogDialog.tsx, src/lib/client/useSheetKeyboard.ts), in
 * WebKit at 402x874. A desktop browser has no on-screen keyboard, so it is
 * stood in for the two ways iOS reports one:
 *
 *  - resize:  the layout viewport itself shrinks (the iOS 27 home-screen
 *             app): the browser window is made KB px shorter;
 *  - overlay: the visual viewport shrinks inside an unchanged layout
 *             viewport (Safari's tab): window.visualViewport is replaced by
 *             a stand-in KB px shorter.
 *
 * Either way, with any text field of the sheet focused (the tag field, the
 * note) the sheet takes its one keyboard layout: Log / Save in the header's
 * top right, no footer bar (Log watch, the heart, Edit existing) on screen,
 * and the content inside the visible area. Moving focus between the fields
 * keeps that layout; leaving them brings the footer back.
 *
 * With VIS=<menu|inline> (the note-visibility placement switch, ?vis=,
 * src/lib/client/noteVisPlacement.ts), also: the control is absent with no text, appears with text
 * without moving the note, stays visible while the note is written with the
 * keyboard up, and choosing a value keeps the note focused.
 *
 * Every /api request is answered by the script with sample data
 * (page.route), so nothing is written. PAGE must be a page that opens the
 * log sheet by itself (e.g. a fixture page with ?open=log|edit). Optional:
 * SHOTS_DIR=<dir> saves screenshots. Not part of `npm test` (it needs a
 * server and a browser). Run:
 *   PLAYWRIGHT_DIR=<dir holding node_modules/playwright> BASE=http://127.0.0.1:<port> \
 *     PAGE='/install/log-sheet?open=log' node scripts/log-sheet-keyboard-pw.mjs
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const BASE = process.env.BASE ?? "http://127.0.0.1:3471";
const PAGE = process.env.PAGE ?? "/install/log-sheet?open=log";
const SHOTS = process.env.SHOTS_DIR;
const VIS = process.env.VIS ?? "";
const MODES = (process.env.MODES ?? "resize,overlay").split(",");
const W = 402;
const H = 874;
const KB = Number(process.env.KB ?? 336);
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

const NOTE = "Mark's best episode. The bit with the cupboard.";
function api(url, method) {
  const p = new URL(url).pathname;
  if (method !== "GET") return { ok: true, added: 0, unwatched: false, warning: null, count: 0 };
  if (p === "/api/log/note") return { default: "public", friends: "ok", private: "ok", choice: true };
  if (p === "/api/tags") return { tags: ["comfort", "british", "cringe", "funny"] };
  if (p === "/api/favorite") return { favorite: false };
  if (p === "/api/log/watches") {
    return { watches: [{ rkey: "3fixture00001", watchedAt: "2026-12-20T21:00:00.000Z", tags: ["british"], note: NOTE }] };
  }
  return {};
}

// overlay mode: a stand-in visualViewport whose height is innerHeight - __kb.
const OVERLAY = () => {
  const real = window.visualViewport;
  const fake = new EventTarget();
  window.__kb = 0;
  Object.defineProperties(fake, {
    height: { get: () => window.innerHeight - window.__kb },
    width: { get: () => window.innerWidth },
    offsetTop: { get: () => 0 },
    offsetLeft: { get: () => 0 },
    pageTop: { get: () => window.scrollY },
    scale: { get: () => (real ? real.scale : 1) },
  });
  Object.defineProperty(window, "visualViewport", { get: () => fake, configurable: true });
  window.__setKb = (px) => {
    window.__kb = px;
    fake.dispatchEvent(new Event("resize"));
  };
};

const frames = (page, n = 4) =>
  page.evaluate((n) => new Promise((r) => { let i = 0; const f = () => (++i >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);

// What is on screen: the visible area's bottom, the footer bar's box (null
// when not rendered), the header's Log / Save shown, the focused field.
const state = (page) =>
  page.evaluate(() => {
    const vv = window.visualViewport;
    const bottom = vv.height + vv.offsetTop;
    const dialog = document.querySelector('[role="dialog"]');
    const primary = [...dialog.querySelectorAll("button")].find((b) => /^(Log watch|Log again|Save|Logging…|Saving…)$/.test(b.textContent.trim()) && !b.hasAttribute("data-sheet-cta"));
    const box = primary && primary.offsetParent ? primary.getBoundingClientRect() : null;
    const cta = dialog.querySelector("[data-sheet-cta]");
    const ctaShown = cta ? !cta.parentElement.inert && getComputedStyle(cta.parentElement).opacity !== "0" : false;
    const note = dialog.querySelector("textarea");
    const vis = dialog.querySelector("[data-note-vis]");
    const visBox = vis && vis.offsetParent ? vis.getBoundingClientRect() : null;
    const active = document.activeElement;
    return {
      bottom,
      footer: box ? { top: box.top, bottom: box.bottom } : null,
      ctaShown,
      noteTop: note.getBoundingClientRect().top,
      noteTextTop: note.getBoundingClientRect().top + parseFloat(getComputedStyle(note).paddingTop),
      vis: visBox ? { top: visBox.top, bottom: visBox.bottom, right: visBox.right } : null,
      active: active === note ? "note" : active?.getAttribute("aria-label") === "Add a tag" ? "tags" : active?.tagName ?? null,
      panelBottom: dialog.getBoundingClientRect().bottom,
    };
  });

async function run(mode) {
  console.log(`\n== ${mode}${VIS ? ` vis=${VIS}` : ""}`);
  const browser = await pw.webkit.launch();
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  if (mode === "overlay") await context.addInitScript(OVERLAY);
  await context.route("**/api/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(api(route.request().url(), route.request().method())) }),
  );
  const page = await context.newPage();
  const url = new URL(PAGE, BASE);
  if (VIS) url.searchParams.set("vis", VIS);
  await page.goto(url.href);
  await page.waitForSelector('[role="dialog"] textarea');
  await page.waitForTimeout(700);
  const tag = (s) => `${mode}${VIS ? `-${VIS}` : ""}-${s}`;
  const shot = (s) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${tag(s)}.png`) }) : null);
  const editing = await page.evaluate(() => /Save/.test(document.querySelector('[role="dialog"]').textContent));
  if (!editing) await page.fill('[role="dialog"] textarea', "");

  const kbUp = async () => {
    if (mode === "resize") await page.setViewportSize({ width: W, height: H - KB });
    else await page.evaluate((kb) => window.__setKb(kb), KB);
    await frames(page, 6);
    await page.waitForTimeout(150);
  };
  const kbDown = async () => {
    if (mode === "resize") await page.setViewportSize({ width: W, height: H });
    else await page.evaluate(() => window.__setKb(0));
    await frames(page, 6);
    await page.waitForTimeout(600);
  };

  let s = await state(page);
  check("keyboard down: footer bar shown, header shows the X", s.footer !== null && !s.ctaShown, JSON.stringify(s));
  if (!editing) await shot("1-rest-empty");

  // The tag field focused, keyboard up.
  await page.focus('[role="dialog"] input[aria-label="Add a tag"]');
  await kbUp();
  await page.keyboard.type("bri");
  await frames(page);
  s = await state(page);
  check("tags focused: no footer bar on screen", s.footer === null || s.footer.top >= s.bottom, JSON.stringify(s));
  check("tags focused: Log in the header", s.ctaShown, JSON.stringify(s));
  check("tags focused: sheet content ends inside the visible area", s.noteTop < s.bottom, JSON.stringify(s));
  await shot("2-tags-focused");

  // Focus moves to the note; the keyboard stays.
  await page.focus('[role="dialog"] textarea');
  await frames(page);
  s = await state(page);
  check("note focused: still the keyboard layout", s.ctaShown && (s.footer === null || s.footer.top >= s.bottom), JSON.stringify(s));
  if (VIS && !editing) {
    check("no text: no visibility control", s.vis === null, JSON.stringify(s.vis));
    const before = s.noteTextTop;
    await page.keyboard.type("M");
    await frames(page);
    s = await state(page);
    const shift = Math.round((s.noteTextTop - before) * 10) / 10;
    console.log(`  note text shift when the control appears: ${shift}px`);
    check("text: control appears, note text does not move", s.vis !== null && Math.abs(shift) < 0.5, `shift ${shift}`);
    await page.keyboard.type("ark's best episode. The bit with the cupboard.");
    await frames(page);
  }
  if (VIS) {
    s = await state(page);
    check("writing: visibility control visible above the keyboard", s.vis !== null && s.vis.bottom <= s.bottom && s.vis.top >= 0, JSON.stringify(s.vis));
    await shot("3-writing");
    // Choose Friends without leaving the note.
    const hadFocus = s.active;
    if (VIS === "menu") {
      await page.tap("[data-note-vis] button[aria-haspopup]");
      await frames(page);
      await shot("4-menu-open");
      await page.tap('[data-note-vis] [role="menuitemradio"]:has-text("Friends")');
    } else {
      await page.tap('[data-note-vis] [role="radio"]:has-text("Friends")');
    }
    await frames(page);
    s = await state(page);
    const chosen = await page.evaluate(() => document.querySelector("[data-note-vis]")?.textContent ?? "");
    check("choosing a value keeps the note focused", hadFocus === "note" && s.active === "note", `${hadFocus} -> ${s.active}`);
    check("the choice took", /Friends/.test(chosen), chosen);
  } else {
    await page.keyboard.type(" Great.");
    await frames(page);
    await shot("3-writing");
  }

  // Leaving the fields: the keyboard goes, the footer comes back.
  await page.evaluate(() => document.activeElement?.blur());
  await kbDown();
  s = await state(page);
  check("keyboard down again: footer back, header X", s.footer !== null && !s.ctaShown && s.footer.bottom <= H, JSON.stringify(s));
  await shot("5-rest-text");
  await browser.close();
}

for (const mode of MODES) await run(mode);
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
