/**
 * Checks for the segmented control's drag (src/components/ui/SegmentedControl.tsx):
 * a finger put down on the control and moved sideways carries the white block
 * along, lighting the segment under it, and the segment under the finger on
 * release is chosen; a tap is the plain click it always was; a mostly vertical
 * move lets go; links (Notes' tabs) and buttons (People) alike; reduced motion
 * jumps from segment to segment; arrow keys unchanged.
 *
 * Offline (npm test): the source checks below. In a browser, against a running
 * dev server with debug routes on (the /debug/segmented fixture):
 *   SEGMENTED_DRAG_URL=http://127.0.0.1:3100 [PLAYWRIGHT=<dir with node_modules/playwright>]
 *   [SEGMENTED_DRAG_SHOTS=<dir>] node scripts/segmented-drag-check.ts
 * The fixture is behind the sign-in gate: SEGMENTED_DRAG_HANDLE and
 * SEGMENTED_DRAG_PASSWORD sign in first (password sign-in, debug routes only;
 * it only reads).
 * Touch input goes through CDP's Input.dispatchTouchEvent (real touch, so
 * touch-action applies); the mouse through Playwright's mouse.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

let failures = 0;
function check(name: string, cond: boolean): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}`);
  }
}
const src = (p: string) => fs.readFileSync(p, "utf8");
const sc = src("src/components/ui/SegmentedControl.tsx");

check("the control is touch-action: pan-y", /className=\{`relative touch-pan-y/.test(sc));
check("pointer capture only once a sideways drag starts", /d\.active = true;[\s\S]{0,80}setPointerCapture\(e\.pointerId\)/.test(sc) && !/onPointerDown[\s\S]{0,300}setPointerCapture/.test(sc.slice(sc.indexOf("const onPointerDown"), sc.indexOf("const onPointerMove"))));
check("a mostly vertical move ends the drag", /if \(dy > DRAG_VERTICAL_PX && dy > dx\) \{\s*endDrag\(\);/.test(sc));
check("pointercancel and the control's own lost capture end the drag (not a segment's implicit touch capture)", /onPointerCancel=\{onPointerCancel\}/.test(sc) && /onLostPointerCapture=\{onLostPointerCapture\}/.test(sc) && /if \(e\.target === e\.currentTarget\) onPointerCancel\(e\)/.test(sc));
check("release chooses by clicking the segment (buttons and links alike)", /refs\.current\[index\]\?\.click\(\)/.test(sc));
check("the click a drag leaves behind is swallowed, the synthetic one isn't", /e\.detail !== 0 && dragEnded\.current/.test(sc) && /dragEnded\.current = false;\s*drag\.current = \{/.test(sc));
check("reduced motion: the block jumps to the segment under the finger", /prefers-reduced-motion: reduce[\s\S]{0,400}reduced \? boxes\[index\]\.left/.test(sc));
check("while dragging: no pressed or hover style, a ghost on the chosen segment; hover only with a real hover", /cls\(on, dragging && s\.value === value\)/.test(sc) && /\? "bg-white\/\[0\.08\] text-gray-200"/.test(sc) && /\[@media\(hover:hover\)\]:hover:text-gray-200/.test(sc) && !/"text-gray-400 hover:/.test(sc));
check("labels darken exactly under the block: a dark copy inside it (overflow-hidden, over the segments), translated back by the block's offset with the same transition", /z-\[2\] overflow-hidden bg-white/.test(sc) && /data-segment-copy[\s\S]{0,120}\$\{slide\}[\s\S]{0,80}translateX\(\$\{-lens\.left\}px\)/.test(sc) && /const slide = dragAt \? "" : animate \? "transition-transform duration-200 ease-out motion-reduce:transition-none"/.test(sc) && /countOf\(s, true\)/.test(sc));
check("aria-selected and tabIndex follow the value, not the drag", /"aria-selected": s\.value === value/.test(sc) && /tabIndex: s\.value === value \? 0 : -1/.test(sc));
check("Notes and People both use the shared control", /<SegmentedControl/.test(src("src/components/NotesTabs.tsx")) && /<SegmentedControl/.test(src("src/components/PeopleRow.tsx")));

const ep = src("src/app/show/[tmdbId]/season/[season]/episode/[episode]/page.tsx");
const season = src("src/app/show/[tmdbId]/season/[season]/page.tsx");
const show = src("src/app/show/[tmdbId]/page.tsx");
const order = (s: string) => ["\"cast\"", "\"support\"", "\"crew\""].map((id) => s.indexOf(`id: ${id}`));
const inOrder = (s: string) => {
  const [a, b, c] = order(s);
  return a >= 0 && b > a && c > b;
};
check("People: Cast | Support | Crew on the episode, season and show pages", inOrder(ep) && inOrder(season) && inOrder(show) && ![ep, season, show].some((s) => /label: "Guests"/.test(s)));
check("the episode page opens on Support", /initialId="support"/.test(ep));

async function browserChecks(base: string): Promise<void> {
  const pwDir = process.env.PLAYWRIGHT;
  const req = createRequire(pwDir ? path.join(path.resolve(pwDir), "x.js") : import.meta.url);
  // Not a dependency of the app: loaded from PLAYWRIGHT (or wherever node
  // finds it), typed loosely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { chromium } = req("playwright") as { chromium: any };
  const shots = process.env.SEGMENTED_DRAG_SHOTS;
  const browser = await chromium.launch();
  try {
    let storageState: unknown;
    if (process.env.SEGMENTED_DRAG_HANDLE && process.env.SEGMENTED_DRAG_PASSWORD) {
      const login = await browser.newContext();
      const r = await login.request.post(`${base}/api/auth/password-login`, {
        data: { handle: process.env.SEGMENTED_DRAG_HANDLE, password: process.env.SEGMENTED_DRAG_PASSWORD },
      });
      check("signed in for the fixture", r.ok());
      storageState = await login.storageState();
      await login.close();
    }
    const mobile = { storageState, viewport: { width: 402, height: 874 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };
    for (const reducedMotion of ["no-preference", "reduce"] as const) {
      const ctx = await browser.newContext({ ...mobile, reducedMotion });
      const page = await ctx.newPage();
      const cdp = await ctx.newCDPSession(page);
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", x: number, y: number) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
      const tag = reducedMotion === "reduce" ? " (reduced motion)" : "";
      await page.goto(`${base}/debug/segmented`, { waitUntil: "networkidle" });
      const compact = page.locator(".fixture-compact");
      const tab = (name: string) => compact.getByRole("tab", { name: new RegExp(`^${name}`) });
      const center = async (name: string) => {
        const b = (await tab(name).boundingBox())!;
        return { x: b.x + b.width / 2, y: b.y + b.height / 2, b };
      };
      const shown = (which: string) => page.locator(`[data-fixture="${which}"]`).textContent();
      await page.waitForTimeout(300);

      // A tap still works.
      const c0 = await center("Cast");
      await page.touchscreen.tap(c0.x, c0.y);
      await page.waitForTimeout(250);
      check(`tap: Cast chosen${tag}`, (await shown("compact")) === "cast" && (await tab("Cast").getAttribute("aria-selected")) === "true");

      // Drag Cast -> (over Support) -> Crew.
      const s = await center("Support");
      const cr = await center("Crew");
      await touch("touchStart", c0.x, c0.y);
      const steps = 12;
      for (let i = 1; i <= steps; i++) {
        await touch("touchMove", c0.x + ((s.x - c0.x) * i) / steps, c0.y + (i % 2));
        await page.waitForTimeout(16);
      }
      await page.waitForTimeout(80);
      const mid = await compact.evaluate((el: HTMLElement) => {
        const lens = el.querySelector("[data-segment-indicator]") as HTMLElement;
        const tabs = [...el.querySelectorAll('[role="tab"]')] as HTMLElement[];
        const r = el.getBoundingClientRect();
        const lr = lens.getBoundingClientRect();
        return {
          dragging: el.hasAttribute("data-dragging"),
          lit: tabs.filter((t) => { const b = t.getBoundingClientRect(); const c = b.left + b.width / 2; const L = (el.querySelector("[data-segment-indicator]") as HTMLElement).getBoundingClientRect(); return c > L.left && c < L.right; }).map((t) => t.textContent),
          selected: tabs.filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.textContent),
          lensCenter: lr.left + lr.width / 2 - r.left,
          supportLeft: tabs[1].getBoundingClientRect().left - lr.left,
        };
      });
      check(`mid-drag: dragging, Support lit, Cast still the selected tab${tag}`, mid.dragging && mid.lit.length === 1 && /^Support/.test(mid.lit[0] ?? "") && /^Cast/.test(mid.selected[0] ?? ""));
      if (reducedMotion === "reduce") check("reduced motion: the block sits exactly on Support mid-drag", Math.abs(mid.supportLeft) < 0.6);
      else {
        const fingerX = s.x - (await compact.boundingBox())!.x;
        check("the block follows the finger mid-drag", Math.abs(mid.lensCenter - fingerX) < 3);
        if (shots) await page.screenshot({ path: path.join(shots, "mid-drag.png"), clip: { x: 0, y: Math.max(0, s.b.y - 120), width: 402, height: 240 } });
      }
      // The finger on the Cast | Support border: the block half over a label.
      // The dark copy under the block sits exactly on the light label, so the
      // part covered is dark and the rest light, letter by letter.
      const border = c0.b.x + c0.b.width;
      for (let i = 1; i <= 6; i++) {
        await touch("touchMove", s.x + ((border - s.x) * i) / 6, s.y);
        await page.waitForTimeout(16);
      }
      await page.waitForTimeout(250);
      const half = await compact.evaluate((el: HTMLElement) => {
        const L = (el.querySelector("[data-segment-indicator]") as HTMLElement).getBoundingClientRect();
        const tabs = [...el.querySelectorAll('[role="tab"]')] as HTMLElement[];
        const copies = [...el.querySelectorAll("[data-segment-copy] > span")] as HTMLElement[];
        const textRect = (n: HTMLElement) => {
          const r = document.createRange();
          r.selectNodeContents(n.firstChild as Node);
          return r.getBoundingClientRect();
        };
        return tabs.map((t, i) => {
          const tr = textRect(t);
          const cr = textRect(copies[i]);
          const covered = Math.max(0, Math.min(tr.right, L.right) - Math.max(tr.left, L.left)) / tr.width;
          return {
            label: t.firstChild?.textContent,
            covered,
            aligned: Math.abs(tr.left - cr.left) < 0.5 && Math.abs(tr.top - cr.top) < 0.5 && Math.abs(tr.width - cr.width) < 0.5,
            light: getComputedStyle(t).color,
            dark: getComputedStyle(copies[i]).color,
            inert: copies[i].closest("[aria-hidden]") !== null && getComputedStyle(copies[i]).pointerEvents === "none" && copies[i].querySelector("a,button,[tabindex]") === null,
          };
        });
      });
      const halfLabel = half.find((h: { covered: number }) => h.covered > 0.15 && h.covered < 0.85);
      if (reducedMotion === "no-preference") {
        check("half-covered: a label is partly under the block (both colours at once)", Boolean(halfLabel));
        check("half-covered: the dark copy sits exactly on the light label", half.every((h: { aligned: boolean }) => h.aligned));
        check("half-covered: light label, dark copy", Boolean(halfLabel) && halfLabel.light !== halfLabel.dark && /rgb\(0, 0, 0\)/.test(halfLabel.dark));
        check("the copy is inert: aria-hidden, pointer-events none, nothing focusable", half.every((h: { inert: boolean }) => h.inert));
        if (shots) await page.screenshot({ path: path.join(shots, "mid-drag-half.png"), clip: { x: 0, y: Math.max(0, s.b.y - 120), width: 402, height: 240 } });
      } else {
        check("reduced motion: the block jumps, never half over a label", !halfLabel);
      }
      for (let i = 1; i <= steps; i++) {
        await touch("touchMove", border + ((cr.x - border) * i) / steps, s.y);
        await page.waitForTimeout(16);
      }
      await touch("touchEnd", cr.x, cr.y);
      await page.waitForTimeout(300);
      check(`release over Crew: Crew chosen${tag}`, (await shown("compact")) === "crew" && (await tab("Crew").getAttribute("aria-selected")) === "true" && !(await compact.getAttribute("data-dragging")));

      // A mostly vertical move: no drag, nothing chosen, the page may scroll.
      const cast = await center("Cast");
      await touch("touchStart", cast.x, cast.y);
      for (let i = 1; i <= 10; i++) {
        await touch("touchMove", cast.x + i, cast.y - i * 12);
        await page.waitForTimeout(16);
      }
      const verticalDragging = (await compact.getAttribute("data-dragging")) !== null;
      await touch("touchEnd", cast.x + 10, cast.y - 120);
      await page.waitForTimeout(300);
      check(`vertical move: no drag, Crew still chosen${tag}`, !verticalDragging && (await shown("compact")) === "crew");
      check(`vertical move: the page scrolled${tag}`, (await page.evaluate(() => window.scrollY)) > 0);
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(200);

      // A drag that starts on a segment that isn't chosen: mid-drag the lens
      // is under the finger, the grey ghost on the still-chosen segment, and
      // the segment the touch went down on shows nothing (no :active).
      {
        const cast0 = await center("Cast");
        await page.touchscreen.tap(cast0.x, cast0.y);
        await page.waitForTimeout(300);
        const sup = await center("Support");
        const crew = await center("Crew");
        await touch("touchStart", sup.x, sup.y);
        for (let i = 1; i <= steps; i++) {
          await touch("touchMove", sup.x + ((crew.x - sup.x) * i) / steps, sup.y);
          await page.waitForTimeout(16);
        }
        await page.waitForTimeout(350);
        const g = await compact.evaluate((el: HTMLElement) => {
          const tabs = [...el.querySelectorAll('[role="tab"]')] as HTMLElement[];
          const bg = (t: HTMLElement) => getComputedStyle(t).backgroundColor;
          const clear = (c: string) => c === "rgba(0, 0, 0, 0)" || c === "transparent";
          return { cast: clear(bg(tabs[0])), support: clear(bg(tabs[1])), lit: tabs.filter((t) => { const b = t.getBoundingClientRect(); const c = b.left + b.width / 2; const L = (el.querySelector("[data-segment-indicator]") as HTMLElement).getBoundingClientRect(); return c > L.left && c < L.right; }).map((t) => t.textContent) };
        });
        check(`ghost: mid-drag from Support, the ghost is on Cast (still chosen), none on Support, Crew lit${tag}`, !g.cast && g.support && /^Crew/.test(g.lit[0] ?? ""));
        if (shots && reducedMotion === "no-preference") await page.screenshot({ path: path.join(shots, "mid-drag-ghost.png"), clip: { x: 0, y: Math.max(0, sup.b.y - 120), width: 402, height: 240 } });
        await touch("touchEnd", crew.x, crew.y);
        await page.waitForTimeout(350);
        const after = await compact.evaluate((el: HTMLElement) => [...el.querySelectorAll('[role="tab"]')].map((t) => getComputedStyle(t).backgroundColor));
        check(`ghost: after release Crew chosen, no ghost or pressed mark left${tag}`, (await shown("compact")) === "crew" && after.every((c: string) => c === "rgba(0, 0, 0, 0)" || c === "transparent"));
      }

      // Links (Notes' tabs): drag All -> You navigates.
      if (reducedMotion === "no-preference") {
        const links = page.locator(".fixture-links");
        const lb = async (name: string) => {
          const b = (await links.getByRole("tab", { name }).boundingBox())!;
          return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
        };
        const a = await lb("All");
        const y = await lb("You");
        await touch("touchStart", a.x, a.y);
        for (let i = 1; i <= steps; i++) {
          await touch("touchMove", a.x + ((y.x - a.x) * i) / steps, a.y);
          await page.waitForTimeout(16);
        }
        await touch("touchEnd", y.x, y.y);
        await page.waitForURL(/tab=you/, { timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(300);
        check("links: drag All -> You goes to ?tab=you", /tab=you/.test(page.url()) && (await shown("links")) === "you");
        // A tap on a link still navigates.
        const f = await lb("Following");
        await page.touchscreen.tap(f.x, f.y);
        await page.waitForURL(/tab=following/, { timeout: 5000 }).catch(() => {});
        check("links: tap Following still navigates", /tab=following/.test(page.url()));
      }
      await ctx.close();
    }

    // Mouse drag and keyboard on the full-width control (desktop).
    const ctx = await browser.newContext({ storageState, viewport: { width: 900, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${base}/debug/segmented`, { waitUntil: "networkidle" });
    const full = page.locator(".fixture-full");
    const fb = async (name: string) => {
      const b = (await full.getByRole("tab", { name }).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    const a = await fb("Cast");
    const z = await fb("Crew");
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(z.x, z.y, { steps: 15 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    check("mouse drag Cast -> Crew on the full control", (await page.locator('[data-fixture="full"]').textContent()) === "crew");
    await full.getByRole("tab", { name: "Support" }).click();
    await page.waitForTimeout(100);
    check("mouse click still works", (await page.locator('[data-fixture="full"]').textContent()) === "support");
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(100);
    check("arrow keys unchanged", (await page.locator('[data-fixture="full"]').textContent()) === "crew" && (await full.getByRole("tab", { name: "Crew" }).evaluate((el: HTMLElement) => el === document.activeElement)));
    await ctx.close();
  } finally {
    await browser.close();
  }
}

const base = process.env.SEGMENTED_DRAG_URL;
if (base) await browserChecks(base.replace(/\/$/, ""));
else console.log("  (browser checks skipped: set SEGMENTED_DRAG_URL to a dev server with debug routes on)");

console.log(failures === 0 ? "\nall segmented-drag checks passed" : `\n${failures} segmented-drag check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
