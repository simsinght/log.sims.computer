/**
 * Checks for the hold menu on a page's title and synopsis
 * (src/components/CopyHold.tsx, on src/components/HoldMenu.tsx, the menu
 * Discover posters use).
 *
 * Offline (always, `npm test`): the pages wire it up with the right rows,
 * selection and the callout are off for coarse pointers only, and the
 * gesture is the Discover one (no default prevented on pointerdown, so a
 * scroll is the browser's).
 *
 * In a browser (only when COPY_MENU_URL is set): drives a running server
 * with Playwright as a 402x874 touch phone. Hold the show title, the
 * episode title and the synopsis: the menu opens, nothing is selected, and
 * each row puts the expected text on the clipboard; a touch that moves
 * (a scroll) opens nothing; a tap on "more" still expands the synopsis.
 * Read-only: it signs in and looks, nothing else.
 *
 *   COPY_MENU_URL=http://127.0.0.1:3000   a dev server (TVLOG_DEBUG_ROUTES=on)
 *   COPY_MENU_HANDLE / COPY_MENU_PASSWORD  an account for password sign-in
 *   PLAYWRIGHT_PATH                       a playwright package dir (else `playwright`)
 *   COPY_MENU_SHOTS                       a directory for screenshots of the open menu
 *
 * Run: node scripts/copy-menu-check.ts
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}
const src = (p: string) => fs.readFileSync(p, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

console.log("offline: wiring");
{
  const show = src("src/app/show/[tmdbId]/page.tsx");
  const season = src("src/app/show/[tmdbId]/season/[season]/page.tsx");
  const ep = src("src/app/show/[tmdbId]/season/[season]/episode/[episode]/page.tsx");
  const hold = src("src/components/CopyHold.tsx");
  const menu = src("src/components/HoldMenu.tsx");
  const discover = src("src/components/DiscoverRow.tsx");
  const clamped = src("src/components/ClampedText.tsx");
  const css = fs.readFileSync("src/app/globals.css", "utf8");

  check("show: the title is a hold (Copy title, Copy title and year, Search)", /<CopyHold\s+as="h1"/.test(show) && /"Copy title"/.test(show) && /"Copy title and year", copy: `\$\{show\.title\} \(\$\{show\.year\}\)`/.test(show) && /"Search", href: `\/search\?q=\$\{encodeURIComponent\(show\.title\)\}`/.test(show));
  check("show: the synopsis is a hold (Copy synopsis)", /"Copy synopsis", copy: show\.overview/.test(show));
  check("season: title (Copy title, Copy show and season) and synopsis", /<CopyHold\s+as="h1"/.test(season) && /"Copy show and season"/.test(season) && /hold=\{\{[\s\S]*?"Copy synopsis", copy: season\.overview/.test(season));
  check("episode: title (Copy title, Copy show and episode as `Show S2E8 · Name`) and synopsis", /<CopyHold\s+as="h1"/.test(ep) && /"Copy show and episode", copy: `\$\{show\.title\} \$\{label\} · \$\{name\}`/.test(ep) && /hold=\{\{[\s\S]*?"Copy synopsis", copy: episode\.overview/.test(ep));
  check("the synopsis toggle stays a separate button (a tap on 'more' expands)", /\{\.\.\.\(hold \? copy\.props : \{\}\)\}/.test(clamped) && /onClick=\{\(\) => setExpanded/.test(clamped));
  check("one menu for Discover and the copy menu (HoldMenu)", /from "@\/components\/HoldMenu"/.test(discover) && /from "@\/components\/HoldMenu"/.test(hold) && /role="menu"/.test(menu) && !/role="menu"/.test(discover + hold));
  check("the Discover gesture (lib/discoverHold), touch and pen only; nothing prevented on press", /createHoldTracker/.test(hold) && /e\.pointerType === "mouse"\) return/.test(hold) && !/onPointer(Down|Move): \(e\) => \{[^}]*preventDefault/.test(hold) && !/touch-action|onTouch(Start|Move)/.test(hold));
  check("a hold's release click is swallowed; pointercancel abandons", /swallowNextClick\(\)/.test(hold) && /onPointerCancel/.test(hold));
  check("copy: Clipboard API with an execCommand fallback, and the app's toast", /navigator\.clipboard\?\.writeText/.test(fs.readFileSync("src/lib/client/copyText.ts", "utf8")) && /execCommand\("copy"\)/.test(fs.readFileSync("src/lib/client/copyText.ts", "utf8")) && /showToast\("Copied"\)/.test(hold));
  check("selection and callout off for coarse pointers only", /@media \(pointer: coarse\) \{\s*\.hold-copy \{\s*-webkit-user-select: none;\s*user-select: none;\s*-webkit-touch-callout: none;/.test(css));
}

const base = process.env.COPY_MENU_URL;
if (!base) {
  console.log("browser: skipped (no COPY_MENU_URL)");
} else {
  await browserChecks(base);
}

if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall copy menu checks passed");

async function browserChecks(base: string) {
  console.log(`browser: ${base}`);
  const pwPath = process.env.PLAYWRIGHT_PATH;
  // Not a dependency of the app: loaded untyped, from PLAYWRIGHT_PATH or the resolver.
  const pw = createRequire(import.meta.url)(pwPath ? path.resolve(pwPath) : "playwright");
  const chromium = pw.chromium ?? pw.default.chromium;
  const shots = process.env.COPY_MENU_SHOTS;
  if (shots) fs.mkdirSync(shots, { recursive: true });

  const browser = await chromium.launch();
  const origin = new URL(base).origin;
  const ctx = await browser.newContext({
    viewport: { width: 402, height: 874 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const page = await ctx.newPage();

  const login = await page.request.post(`${base}/api/auth/password-login`, {
    data: { handle: process.env.COPY_MENU_HANDLE, password: process.env.COPY_MENU_PASSWORD },
  });
  check("signed in", login.ok(), login.status());
  if (!login.ok()) {
    await browser.close();
    return;
  }

  const cdp = await ctx.newCDPSession(page);
  const touch = (type: string, x: number, y: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function centerOf(sel: string) {
    let box = await page.locator(sel).first().boundingBox();
    if (box && (box.y < 60 || box.y + 40 > 874)) {
      await page.evaluate((y: number) => window.scrollBy({ top: y - 300, behavior: "instant" }), box.y);
      await wait(300);
      box = await page.locator(sel).first().boundingBox();
    }
    if (!box) throw new Error(`no box for ${sel}`);
    return { x: box.x + Math.min(box.width / 2, 60), y: box.y + Math.min(box.height / 2, 14) };
  }
  async function hold(sel: string) {
    const { x, y } = await centerOf(sel);
    await touch("touchStart", x, y);
    await wait(650);
    await touch("touchEnd", x, y);
    await wait(150);
  }
  const menuOpen = () => page.locator("[data-hold-menu] [role=menu]").count().then((n: number) => n > 0);
  const items = () => page.locator("[data-hold-menu] [role=menuitem]").allInnerTexts();
  async function pick(label: string): Promise<string> {
    await page.evaluate(() => navigator.clipboard.writeText(""));
    await page.locator("[data-hold-menu] [role=menuitem]", { hasText: new RegExp(`^${label}$`) }).click();
    await wait(200);
    return page.evaluate(() => navigator.clipboard.readText());
  }
  const selection = () => page.evaluate(() => String(window.getSelection()));
  async function shot(name: string) {
    if (shots) await page.screenshot({ path: path.join(shots, name) });
  }
  async function closeMenu() {
    await page.keyboard.press("Escape");
    await wait(100);
  }
  async function open(url: string) {
    await page.goto(`${base}${url}`, { waitUntil: "networkidle" });
  }

  const TITLE = "h1[data-hold-copy]";
  const SYNOPSIS = "p[data-hold-copy]";

  // Cyberpunk: Edgerunners: one season; the task's example is S2E8, which
  // TMDB may not have, so S1E8 stands in.
  await open("/show/105248");
  check("the page is a coarse-pointer phone", await page.evaluate(() => matchMedia("(pointer: coarse)").matches));
  const title = (await page.locator(TITLE).first().innerText()).trim();
  check("show title: user-select none", (await page.locator(TITLE).first().evaluate((el: Element) => getComputedStyle(el).webkitUserSelect || getComputedStyle(el).userSelect)) === "none");
  await hold(TITLE);
  check("show title: a hold opens the menu", await menuOpen());
  check("…with no selection", (await selection()) === "", await selection());
  const showItems = await items();
  check("…rows: Copy title, Copy title and year, Search", JSON.stringify(showItems.slice(0, 2)) === JSON.stringify(["Copy title", "Copy title and year"]) && showItems[2] === "Search", showItems);
  await shot("show-title.png");
  check("Copy title", (await pick("Copy title")) === title);
  check("…the menu closes and the toast says Copied", !(await menuOpen()) && (await page.getByText("Copied").count()) > 0);
  await hold(TITLE);
  check("Copy title and year", /^.+ \(\d{4}\)$/.test(await pick("Copy title and year")));
  await hold(TITLE);
  await page.locator("[data-hold-menu] [role=menuitem]", { hasText: /^Search$/ }).click();
  await page.waitForURL(/\/search\?q=/, { timeout: 5000 }).catch(() => {});
  check("Search opens /search?q=<title>", decodeURIComponent(new URL(page.url()).searchParams.get("q") ?? "") === title, page.url());

  await open("/show/105248");
  {
    const { x, y } = await centerOf(TITLE);
    await touch("touchStart", x, y);
    for (let i = 1; i <= 8; i++) {
      await touch("touchMove", x, y - i * 6);
      await wait(20);
    }
    await wait(600);
    await touch("touchEnd", x, y - 48);
    await wait(150);
    check("a touch that moves (a scroll) opens nothing", !(await menuOpen()));
  }
  await open("/show/105248");
  if (await page.locator(SYNOPSIS).count()) {
    await hold(SYNOPSIS);
    check("show synopsis: a hold opens Copy synopsis", JSON.stringify(await items()) === JSON.stringify(["Copy synopsis"]), await items());
    await shot("show-synopsis.png");
    const want = (await page.locator(SYNOPSIS).first().innerText()).trim();
    check("Copy synopsis", (await pick("Copy synopsis")).trim() === want);
  }

  await open("/show/105248/season/1/episode/8");
  const epName = await page.locator(TITLE).first().evaluate((el: Element) => (el.childNodes[1]?.textContent ?? "").trim());
  await hold(TITLE);
  check("episode title: rows Copy title, Copy show and episode", JSON.stringify(await items()) === JSON.stringify(["Copy title", "Copy show and episode"]), await items());
  check("…with no selection", (await selection()) === "");
  await shot("episode-title.png");
  check("Copy title (the episode's)", (await pick("Copy title")) === epName);
  await hold(TITLE);
  const both = await pick("Copy show and episode");
  check("Copy show and episode: `Show S1E8 · Name`", both === `Cyberpunk: Edgerunners S1E8 · ${epName}`, both);

  await hold(SYNOPSIS);
  check("episode synopsis: a hold opens Copy synopsis", JSON.stringify(await items()) === JSON.stringify(["Copy synopsis"]));
  check("…with no selection", (await selection()) === "");
  await shot("episode-synopsis.png");
  await closeMenu();
  // Every season page: the heading is plain text (no link inside the hold
  // area), the show's line above it is the way to the show; a season named
  // after its show (lib/seasonTitle) keeps "Copy show and season" to the
  // show once.
  for (const url of ["/show/105248/season/2", "/show/1399/season/1"]) {
    await open(url);
    const seasonName = (await page.locator(TITLE).first().innerText()).trim();
    const showTitle = url.includes("105248") ? "Cyberpunk: Edgerunners" : "Game of Thrones";
    const repeats = seasonName.toLowerCase().startsWith(showTitle.toLowerCase());
    check(`season title (${url}): no link inside the heading`, (await page.locator(`${TITLE} a`).count()) === 0);
    await hold(TITLE);
    check(`…rows Copy title, Copy show and season`, JSON.stringify(await items()) === JSON.stringify(["Copy title", "Copy show and season"]), await items());
    check("…Copy title", (await pick("Copy title")) === seasonName);
    await hold(TITLE);
    const both = await pick("Copy show and season");
    check(`…Copy show and season, the show once (${both})`, both === (repeats ? seasonName : `${showTitle} ${seasonName}`));
    check("…no navigation from the hold", new URL(page.url()).pathname === url);
    const showPath = url.slice(0, url.indexOf("/season"));
    const crumb = page.locator(`a[href="${showPath}"]`, { hasText: showTitle }).first();
    check("…the show's line with a chevron above the heading", (await crumb.count()) === 1 && (await crumb.locator("svg").count()) === 1);
    await crumb.tap();
    await page.waitForURL((u: URL) => u.pathname === showPath, { timeout: 10000 }).catch(() => {});
    check("…a tap on the show's line opens the show", new URL(page.url()).pathname === showPath, page.url());
  }

  // A synopsis long enough to be clamped: the first of these that has "more".
  let expandChecked = false;
  for (const url of ["/show/105248/season/1/episode/8", "/show/105248/season/1", "/show/1399/season/1", "/show/95396/season/1", "/show/1396/season/1", "/show/1399/season/1/episode/1"]) {
    await open(url);
    const more = page.getByRole("button", { name: "more" });
    if (!(await more.count())) continue;
    const { x, y } = await centerOf(SYNOPSIS);
    await touch("touchStart", x, y);
    await touch("touchEnd", x, y);
    await wait(150);
    check(`a tap on the synopsis opens no menu (${url})`, !(await menuOpen()));
    await hold(SYNOPSIS);
    check("…a hold on the clamped synopsis opens the menu", await menuOpen());
    await closeMenu();
    await more.tap();
    await wait(150);
    check("…and a tap on 'more' still expands it", (await page.getByRole("button", { name: "less" }).count()) === 1);
    expandChecked = true;
    break;
  }
  check("found a clamped synopsis to try 'more' on", expandChecked);

  await ctx.close();
  await browser.close();
}
