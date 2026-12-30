/**
 * Browser check for the log sheet with the on-screen keyboard up
 * (src/components/LogDialog.tsx, src/lib/client/useSheetKeyboard.ts), in
 * WebKit at 402x874. A desktop browser has no on-screen keyboard, so it is
 * stood in for the two ways iOS reports one:
 *
 *  - resize:  the layout viewport itself shrinks (the iOS 27 home-screen
 *             app): the browser window is made KB px shorter;
 *  - overlay: the visual viewport shrinks inside an unchanged layout
 *             viewport: window.visualViewport is replaced by a stand-in KB
 *             px shorter;
 *  - safari:  as overlay, but as Safari's tab does it: the page behind the
 *             sheet is scrolled (the sheet's scroll lock pins <body> at
 *             -scrollY) and the visual viewport is also panned down
 *             (offsetTop PAN px). Only the numbers pan: the browser still
 *             draws from the layout viewport's top.
 *
 * Either way, with any text field of the sheet focused (the tag field, the
 * note) the sheet takes its one keyboard layout: Log / Save in the header's
 * top right, no footer bar (Log watch, the heart, Edit existing) on screen,
 * and the content inside the visible area. Moving focus between the fields
 * keeps that layout; leaving them brings the footer back.
 *
 * The note-visibility line (src/lib/client/noteVisPlacement.ts): with no
 * VIS the page is opened without ?vis= and the default ("menu") is checked;
 * VIS=<menu|inline|row> opens it with that ?vis=. For menu and inline,
 * also: no line while the note is empty; the first character brings it
 * (the text keeps its place on screen, the sheet grows upward) and later
 * typing moves nothing; it stays visible while the note is written with the
 * keyboard up; choosing a value keeps the note focused; menu: it opens on
 * its own line, inside the sheet, clear of the header's Log.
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
// The placement expected on the page: the default with no ?vis=.
const PLACE = VIS === "row" || VIS === "inline" ? VIS : "menu";
const MODES = (process.env.MODES ?? "resize,overlay,safari").split(",");
const PAN = Number(process.env.PAN ?? 120);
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

// overlay / safari modes: a stand-in visualViewport whose height is
// innerHeight - __kb, panned down by __pan.
const OVERLAY = () => {
  const real = window.visualViewport;
  const fake = new EventTarget();
  window.__kb = 0;
  window.__pan = 0;
  Object.defineProperties(fake, {
    height: { get: () => window.innerHeight - window.__kb },
    width: { get: () => window.innerWidth },
    offsetTop: { get: () => window.__pan },
    offsetLeft: { get: () => 0 },
    pageTop: { get: () => window.scrollY },
    scale: { get: () => (real ? real.scale : 1) },
  });
  Object.defineProperty(window, "visualViewport", { get: () => fake, configurable: true });
  window.__setKb = (px, pan = 0) => {
    window.__kb = px;
    window.__pan = pan;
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
      noteInSheet: note.getBoundingClientRect().top - dialog.getBoundingClientRect().top,
      noteLine: !![...note.parentElement.querySelectorAll("span")].find((e) => e.textContent === "Note"),
      vis: visBox ? { top: visBox.top, bottom: visBox.bottom, right: visBox.right } : null,
      active: active === note ? "note" : active?.getAttribute("aria-label") === "Add a tag" ? "tags" : active?.tagName ?? null,
      panelBottom: dialog.getBoundingClientRect().bottom,
    };
  });

async function run(mode) {
  console.log(`\n== ${mode} ${VIS ? `vis=${VIS}` : `(no ?vis=, ${PLACE})`}`);
  const browser = await pw.webkit.launch();
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  if (mode !== "resize") await context.addInitScript(OVERLAY);
  await context.route("**/api/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(api(route.request().url(), route.request().method())) }),
  );
  const page = await context.newPage();
  const url = new URL(PAGE, BASE);
  if (VIS) url.searchParams.set("vis", VIS);
  const open = url.searchParams.get("open");
  if (mode === "safari" && open) {
    // Open the sheet over a page scrolled 600px down.
    url.searchParams.delete("open");
    await page.goto(url.href);
    await page.waitForTimeout(1500);
    await page.evaluate(() => {
      const pad = document.createElement("div");
      pad.style.height = "2400px";
      document.querySelector("main").append(pad);
      window.scrollTo(0, 600);
    });
    const label = { log: "Log", again: "Log again", edit: "Edit log" }[open];
    await page.waitForTimeout(1500);
    // A script click: a Playwright click would scroll the button into view.
    await page.evaluate((label) => [...document.querySelectorAll("main button")].find((b) => b.textContent.trim() === label).click(), label);
  } else {
    await page.goto(url.href);
  }
  await page.waitForSelector('[role="dialog"] textarea');
  await page.waitForTimeout(700);
  const tag = (s) => `${mode}-${VIS || "default"}-${s}`;
  const shot = (s) => (SHOTS ? page.screenshot({ path: path.join(SHOTS, `${tag(s)}.png`) }) : null);
  const editing = await page.evaluate(() => /Save/.test(document.querySelector('[role="dialog"]').textContent));
  if (!editing) await page.fill('[role="dialog"] textarea', "");

  const kbUp = async () => {
    if (mode === "resize") await page.setViewportSize({ width: W, height: H - KB });
    else await page.evaluate(([kb, pan]) => window.__setKb(kb, pan), [KB, mode === "safari" ? PAN : 0]);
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
  if (PLACE !== "row" && !editing) {
    check("no text: no visibility control, no label line", s.vis === null && !s.noteLine, JSON.stringify(s));
    await shot("2b-note-empty");
    // The first character brings the line in over the text: the one move.
    const first = s;
    await page.keyboard.type("M");
    await frames(page);
    s = await state(page);
    const onScreen = Math.round((s.noteTextTop - first.noteTextTop) * 10) / 10;
    const inSheet = Math.round((s.noteInSheet - first.noteInSheet) * 10) / 10;
    console.log(`  first character: note text moves ${onScreen}px on screen, ${inSheet}px down the sheet`);
    check("first character: label line and control appear", s.vis !== null && s.noteLine, JSON.stringify(s));
    await shot("3a-first-char");
    // From then on nothing moves: more text, and deleting back to one character.
    const settled = s;
    await page.keyboard.type("ark");
    await frames(page);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await frames(page);
    s = await state(page);
    const later = Math.round((s.noteTextTop - settled.noteTextTop) * 10) / 10;
    console.log(`  typing on, then deleting back to one character: ${later}px`);
    check("later typing / deleting to one character: 0px", Math.abs(later) < 0.5 && s.vis !== null, `shift ${later}`);
    // Emptied: the line goes again and the note is back where it started.
    await page.keyboard.press("Backspace");
    await frames(page);
    s = await state(page);
    check("emptied: line gone, note back in place", s.vis === null && !s.noteLine && Math.abs(s.noteInSheet - first.noteInSheet) < 0.5, JSON.stringify(s));
    await page.keyboard.type("M");
    await frames(page);
    // The line's spacing: divider to the label = label to the note's text.
    const g = await page.evaluate(() => {
      const note = document.querySelector('[role="dialog"] textarea');
      const block = note.parentElement;
      const label = [...block.querySelectorAll("span")].find((e) => e.textContent === "Note");
      const top = block.getBoundingClientRect().top + parseFloat(getComputedStyle(block).borderTopWidth);
      const l = label.getBoundingClientRect();
      const text = note.getBoundingClientRect().top + parseFloat(getComputedStyle(note).paddingTop);
      return { above: l.top - top, below: text - l.bottom };
    });
    console.log(`  divider to the line: ${g.above}px, line to the note's text: ${g.below}px`);
    check("the line sits as far from the divider as from the text", Math.abs(g.above - g.below) < 0.5, JSON.stringify(g));
    await page.keyboard.type("ark's best episode. The bit with the cupboard.");
    await frames(page);
  }
  if (PLACE !== "row") {
    s = await state(page);
    check("writing: visibility control visible above the keyboard", s.vis !== null && s.vis.bottom <= s.bottom && s.vis.top >= 0, JSON.stringify(s.vis));
    await shot("3-writing");
    // Choose Friends without leaving the note.
    const hadFocus = s.active;
    if (PLACE === "menu") {
      await page.tap("[data-note-vis] button[aria-haspopup]");
      await frames(page);
      await shot("4-menu-open");
      // The menu is drawn by its button, inside the sheet, clear of the
      // header's Log / Save. "Its button" is the visible control (the line's
      // text box, not the 44px target overhanging it).
      const m = await page.evaluate(() => {
        const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right }; };
        const dialog = document.querySelector('[role="dialog"]');
        const scroller = dialog.querySelector("textarea").closest(".overflow-y-auto");
        return {
          button: r(document.querySelector("[data-note-vis]")),
          menu: r(document.querySelector("[data-note-vis-panel]")),
          panel: r(dialog),
          area: r(scroller),
          cta: r(dialog.querySelector("[data-sheet-cta]")),
          scrollY: window.scrollY,
          bodyTop: document.body.style.top,
        };
      });
      // Below or above the control, or laid over its own line.
      const gap = m.menu.top >= m.button.bottom - 1 ? m.menu.top - m.button.bottom
        : m.menu.bottom <= m.button.top + 1 ? m.button.top - m.menu.bottom
        : 0;
      console.log(`  menu ${Math.round(m.menu.top)}-${Math.round(m.menu.bottom)}, control ${Math.round(m.button.top)}-${Math.round(m.button.bottom)}, gap ${Math.round(gap)}px (page lock top ${m.bodyTop || "none"})`);
      check("menu: overlaps or touches its control's line", m.menu.top <= m.button.bottom + 12 && m.menu.bottom >= m.button.top - 12 && m.menu.right >= m.button.right, JSON.stringify(m));
      check("menu: inside the sheet's scroll area (not clipped, not over the header)", m.menu.top >= m.area.top && m.menu.bottom <= m.area.bottom && m.menu.left >= m.panel.left && m.menu.right <= m.panel.right, JSON.stringify(m));
      check("menu: inside the sheet panel", m.menu.top >= m.panel.top && m.menu.bottom <= m.panel.bottom && m.menu.left >= m.panel.left && m.menu.right <= m.panel.right, JSON.stringify(m));
      check("menu: clear of the header's Log", m.menu.top >= m.cta.bottom || m.menu.right <= m.cta.left, JSON.stringify(m));
      check("menu: inside the visible area", m.menu.top >= s.bottom - (await page.evaluate(() => window.visualViewport.height)) && m.menu.bottom <= s.bottom, JSON.stringify(m));
      await page.tap('[data-note-vis-panel] [role="radio"]:has-text("Friends")');
    } else {
      await page.tap('[data-note-vis] [role="radio"]:has-text("Friends")');
    }
    await frames(page);
    s = await state(page);
    const chosen = await page.evaluate(() => document.querySelector("[data-note-vis]")?.textContent ?? "");
    check("choosing a value keeps the note focused", hadFocus === "note" && s.active === "note", `${hadFocus} -> ${s.active}`);
    check("the choice took", /Friends/.test(chosen), chosen);
    if (PLACE === "menu") {
      // A long note, scrolled inside the field: the menu still opens on its
      // line, inside the sheet.
      await page.evaluate(() => {
        const t = document.querySelector('[role="dialog"] textarea');
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        set.call(t, Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of a long note.`).join("\n"));
        t.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await frames(page);
      await page.evaluate(() => { const t = document.querySelector('[role="dialog"] textarea'); t.scrollTop = t.scrollHeight; });
      await page.tap("[data-note-vis] button[aria-haspopup]");
      await frames(page);
      const L = await page.evaluate(() => {
        const r = (el) => el.getBoundingClientRect();
        const dialog = document.querySelector('[role="dialog"]');
        const t = dialog.querySelector("textarea");
        const c = r(document.querySelector("[data-note-vis]"));
        const m = r(document.querySelector("[data-note-vis-panel]"));
        const a = r(t.closest(".overflow-y-auto"));
        return { scrolled: t.scrollTop, near: m.top <= c.bottom + 12 && m.bottom >= c.top - 12, inside: m.top >= a.top && m.bottom <= a.bottom, focus: document.activeElement === t };
      });
      check("long note, scrolled: menu on its line, inside the sheet, note still focused", L.scrolled > 0 && L.near && L.inside && L.focus, JSON.stringify(L));
      await shot("6-long-note-menu");
      // Escape closes the menu, not the sheet.
      await page.keyboard.press("Escape");
      await frames(page);
      const after = await page.evaluate(() => ({ menu: !!document.querySelector("[data-note-vis-panel]"), sheet: !!document.querySelector('[role="dialog"]') }));
      check("Escape closes the menu and leaves the sheet open", !after.menu && after.sheet, JSON.stringify(after));
    }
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
