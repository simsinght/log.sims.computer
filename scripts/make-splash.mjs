// Regenerates the iOS launch images (apple-touch-startup-image) for the
// installed app:
//
//   TVLOG_PLAYWRIGHT=/path/to/dir-with-node_modules/playwright node scripts/make-splash.mjs
//
// (or with `playwright` resolvable from the repo; it is not a dependency).
//
// Each image is the page background with the "tvlog" wordmark drawn exactly as
// the app header draws it (src/components/AppHeader.tsx: a 56px row, 16px side
// padding, text-lg bold tracking-tight in --foreground, Arial), with the row
// starting at the device's top safe-area inset, so a cold launch hands over to
// the home page without the mark moving. The page is rendered by a real
// browser at the device's size and pixel ratio, then recompressed with sharp
// (Next's own image dependency) as a small palette PNG.
//
// iOS picks a startup image only when its media query matches the device
// exactly (device-width, device-height, -webkit-device-pixel-ratio,
// orientation) and the PNG is exactly the screen's pixel size; no match means
// a blank launch. The list below is the single source for both the files and
// the <link> tags (src/app/layout.tsx reads the JSON this script
// writes). Portrait only.
//
// Outputs: public/splash/<VERSION>/<px-w>x<px-h>.png and
// src/lib/splash-devices.json. The folder is versioned because the images are
// served with a one-year immutable cache (next.config.ts): change the design,
// bump VERSION.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VERSION = "v1";
const OUT_DIR = path.join(root, "public/splash", VERSION);
const JSON_OUT = path.join(root, "src/lib/splash-devices.json");

// Same values as globals.css (--background, --foreground) and tailwind.config.
const BG = "#0a0a0a";
const FG = "#ededed";

// Points, scale, and the portrait top safe-area inset (where the header row
// starts). Insets: useyourloaf.com's per-generation screen-size posts (17,
// 16, 15, 14 series) and the long-standing values for older models. Where two
// models share a size and differ in inset, the note says which one wins.
const DEVICES = [
  { w: 440, h: 956, dpr: 3, top: 62, models: "iPhone 17 Pro Max, 16 Pro Max" },
  { w: 430, h: 932, dpr: 3, top: 59, models: "iPhone 16 Plus, 15 Pro Max, 15 Plus, 14 Pro Max" },
  { w: 428, h: 926, dpr: 3, top: 47, models: "iPhone 14 Plus, 13 Pro Max, 12 Pro Max" },
  { w: 420, h: 912, dpr: 3, top: 68, models: "iPhone Air" },
  { w: 414, h: 896, dpr: 3, top: 44, models: "iPhone 11 Pro Max, XS Max" },
  { w: 414, h: 896, dpr: 2, top: 48, models: "iPhone 11, XR" },
  { w: 414, h: 736, dpr: 3, top: 20, models: "iPhone 8 Plus, 7 Plus" },
  { w: 402, h: 874, dpr: 3, top: 62, models: "iPhone 18 Pro, 17 Pro, 17, 16 Pro" },
  { w: 393, h: 852, dpr: 3, top: 59, models: "iPhone 16, 15 Pro, 15, 14 Pro" },
  { w: 390, h: 844, dpr: 3, top: 47, models: "iPhone 16e, 14, 13 Pro, 13, 12 Pro, 12" },
  // X / XS / 11 Pro have a 44pt inset; the 12 mini / 13 mini 50pt. One
  // image serves both (same media query): the minis are the newer phones.
  { w: 375, h: 812, dpr: 3, top: 50, models: "iPhone 13 mini, 12 mini, 11 Pro, XS, X" },
  { w: 375, h: 667, dpr: 2, top: 20, models: "iPhone SE (2nd/3rd gen), 8, 7" },
];

function html({ top }) {
  // Mirrors AppHeader's markup and classes: header > .container.h-14.px-4 >
  // a.text-lg.font-bold.tracking-tight.
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html, body { margin: 0; background: ${BG}; }
    body { color: ${FG}; font-family: Arial, Helvetica, sans-serif; }
    header { padding-top: ${top}px; }
    .row { display: flex; align-items: center; height: 56px; padding: 0 16px; }
    a { font-size: 1.125rem; line-height: 1.75rem; font-weight: 700; letter-spacing: -0.025em; }
  </style></head><body><header><div class="row"><a>tvlog</a></div></header></body></html>`;
}

async function loadPlaywright() {
  const dir = process.env.TVLOG_PLAYWRIGHT;
  if (dir) {
    const require = createRequire(path.join(path.resolve(dir), "noop.js"));
    const mod = await import(require.resolve("playwright"));
    return mod.default ?? mod;
  }
  const mod = await import("playwright");
  return mod.default ?? mod;
}

const { webkit, chromium } = await loadPlaywright();
// WebKit draws text the way the installed app does; Chromium as a fallback.
let browser;
try {
  browser = await webkit.launch();
} catch (err) {
  console.warn(`webkit unavailable (${err.message.split("\n")[0]}); using chromium`);
  browser = await chromium.launch();
}
console.log(`rendering with ${browser.browserType().name()}`);

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

const entries = [];
for (const d of DEVICES) {
  const pw = d.w * d.dpr;
  const ph = d.h * d.dpr;
  const ctx = await browser.newContext({
    viewport: { width: d.w, height: d.h },
    deviceScaleFactor: d.dpr,
  });
  const page = await ctx.newPage();
  await page.setContent(html(d));
  const raw = await page.screenshot({ type: "png" });
  await ctx.close();
  const png = await sharp(raw)
    .removeAlpha()
    .png({ palette: true, colours: 32, compressionLevel: 9, effort: 10 })
    .toBuffer();
  const meta = await sharp(png).metadata();
  if (meta.width !== pw || meta.height !== ph) {
    throw new Error(`${d.w}x${d.h}@${d.dpr}: got ${meta.width}x${meta.height}, want ${pw}x${ph}`);
  }
  const name = `${pw}x${ph}.png`;
  fs.writeFileSync(path.join(OUT_DIR, name), png);
  entries.push({
    url: `/splash/${VERSION}/${name}`,
    media:
      `(device-width: ${d.w}px) and (device-height: ${d.h}px) and ` +
      `(-webkit-device-pixel-ratio: ${d.dpr}) and (orientation: portrait)`,
    models: d.models,
  });
  console.log(`${name.padEnd(14)} ${String(png.length).padStart(6)} B  ${d.models}`);
}
await browser.close();

fs.writeFileSync(JSON_OUT, JSON.stringify(entries, null, 2) + "\n");
console.log(`wrote ${entries.length} images to ${path.relative(root, OUT_DIR)} and ${path.relative(root, JSON_OUT)}`);
