// Regenerates every raster app icon from the source art, so an icon change is
// one command:
//
//   node scripts/build-icons.mjs
//
// Source: assets/icon/tvlog-icon.svg — a 1024x1024 full-bleed square on the
// app background (#0a0a0a), no baked corners.
//
// Outputs:
//   src/app/apple-icon.png            180, full-bleed and opaque (iOS masks it)
//   public/icons/icon-192.png         purpose "any": rounded corners baked in
//   public/icons/icon-512.png           (rx = 14/64 of the side, transparent
//                                        outside), matching src/app/icon.svg
//   public/icons/icon-maskable-512.png purpose "maskable": background edge to
//                                        edge, art scaled into the central
//                                        safe circle (radius 40% of the side)
//   public/icons/icon-32.png          32, rounded: the PNG favicon fallback
//   src/app/favicon.ico               32, rounded, one PNG inside an ICO (for
//                                        crawlers/browsers that only ask for
//                                        /favicon.ico)
//   public/og/tvlog-card.png          1200x630 link-preview card (og:image,
//                                        twitter:image): the mark, the
//                                        wordmark and the tagline on the app
//                                        background
//
// The card's text is pre-outlined to paths in assets/og/text-paths.json (no
// font needed at render time, so the output is the same on any machine). To
// change the tagline, re-outline it first: see scripts/outline-og-text.py.
//
// The favicon (src/app/icon.svg) is a hand-simplified cut of the same drawing
// and is not generated here; update it by hand if the art changes.
//
// Uses sharp, which is already installed as Next's image dependency (no extra
// dev dependency). Run `npm install` first.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(root, "assets/icon/tvlog-icon.svg");
const BG = "#0a0a0a";
const SIDE = 1024;
const CORNER = (14 / 64) * SIDE; // the favicon's rounded-corner convention
const SAFE_RADIUS = 0.38 * SIDE; // a little inside the 40% maskable safe circle

const src = fs.readFileSync(SOURCE, "utf8");
const inner = src.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const wrap = (body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIDE} ${SIDE}" width="${SIDE}" height="${SIDE}">${body}</svg>`;

async function render(svg, size, { opaque = false } = {}) {
  // Rasterise at 2x the target, then downsample.
  let img = sharp(Buffer.from(svg), { density: (72 * size * 2) / SIDE }).resize(size, size, {
    kernel: "lanczos3",
  });
  if (opaque) img = img.flatten({ background: BG }).removeAlpha();
  return img.png({ compressionLevel: 9 }).toBuffer();
}

// Where the art sits: the centre of its bounding box and the farthest drawn
// pixel from that centre, measured on a 256px render.
async function artCircle() {
  const n = 256;
  const { data, info } = await sharp(Buffer.from(src), { density: (72 * n) / SIDE })
    .resize(n, n)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pts = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const i = (y * n + x) * info.channels;
      if (data[i] + data[i + 1] + data[i + 2] > 3 * 60) pts.push([x + 0.5, y + 0.5]);
    }
  }
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const r = Math.max(...pts.map(([x, y]) => Math.hypot(x - cx, y - cy))) + 1;
  const k = SIDE / n;
  return { cx: cx * k, cy: cy * k, r: r * k };
}

const rounded = wrap(
  `<defs><clipPath id="c"><rect width="${SIDE}" height="${SIDE}" rx="${CORNER}"/></clipPath></defs>` +
    `<g clip-path="url(#c)">${inner}</g>`,
);

const { cx, cy, r } = await artCircle();
const s = SAFE_RADIUS / r;
const maskable = wrap(
  `<rect width="${SIDE}" height="${SIDE}" fill="${BG}"/>` +
    `<g transform="translate(${(SIDE / 2 - s * cx).toFixed(2)} ${(SIDE / 2 - s * cy).toFixed(2)}) scale(${s.toFixed(4)})">${inner}</g>`,
);

// An ICO holding one PNG (valid since Windows Vista; every browser and
// crawler that still asks for /favicon.ico reads it).
function ico(png, size) {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(0, 0); // reserved
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(1, 4); // one image
  head.writeUInt8(size >= 256 ? 0 : size, 6);
  head.writeUInt8(size >= 256 ? 0 : size, 7);
  head.writeUInt8(0, 8); // no palette
  head.writeUInt8(0, 9);
  head.writeUInt16LE(1, 10); // planes
  head.writeUInt16LE(32, 12); // bits per pixel
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18); // data offset
  return Buffer.concat([head, png]);
}

// The link-preview card. The mark is the drawing without its background
// square, cropped like components/TvlogMark.tsx (viewBox 130 90 712 790).
const OG_W = 1200;
const OG_H = 630;
const FG = "#ededed";
const MUTED = "#9ca3af"; // Tailwind gray-400: the landing page's tagline colour
const text = JSON.parse(fs.readFileSync(path.join(root, "assets/og/text-paths.json"), "utf8"));
const markBody = inner.replace(/<rect width="1024" height="1024"[^>]*\/>/, "");
const MARK = { x: 130, y: 90, w: 712, h: 790 };

function card() {
  const markH = 430;
  const markW = (markH * MARK.w) / MARK.h;
  const wordSize = 200; // px per em
  const tagSize = 50;
  const tagLead = 64;
  const gap = 64; // mark to text
  const wordW = (text.wordmark.advance * wordSize) / 1000;
  const tagW = Math.max(...text.tagline.map((l) => (l.advance * tagSize) / 1000));
  const textW = Math.max(wordW, tagW);
  const left = (OG_W - (markW + gap + textW)) / 2;
  const markY = (OG_H - markH) / 2;
  // Text block: cap height of the wordmark (~0.72 em) plus the tagline lines,
  // centred on the mark.
  const wordCap = 0.72 * wordSize;
  const blockH = wordCap + 56 + tagLead * (text.tagline.length - 1) + 0.72 * tagSize;
  const textX = left + markW + gap;
  const wordBase = (OG_H - blockH) / 2 + wordCap;
  const lines = text.tagline
    .map((l, i) => {
      const y = wordBase + 56 + 0.72 * tagSize + i * tagLead;
      return `<path transform="translate(${textX.toFixed(1)} ${y.toFixed(1)}) scale(${tagSize / 1000})" fill="${MUTED}" d="${l.d}"/>`;
    })
    .join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${OG_W} ${OG_H}" width="${OG_W}" height="${OG_H}">` +
    `<rect width="${OG_W}" height="${OG_H}" fill="${BG}"/>` +
    `<svg x="${left.toFixed(1)}" y="${markY.toFixed(1)}" width="${markW.toFixed(1)}" height="${markH}" viewBox="${MARK.x} ${MARK.y} ${MARK.w} ${MARK.h}">${markBody}</svg>` +
    // Optical nudge: the wordmark's "t" has a little left side-bearing.
    `<path transform="translate(${(textX - 0.02 * wordSize).toFixed(1)} ${wordBase.toFixed(1)}) scale(${wordSize / 1000})" fill="${FG}" d="${text.wordmark.d}"/>` +
    lines +
    `</svg>`
  );
}

const outputs = [
  ["src/app/apple-icon.png", src, 180, { opaque: true }],
  ["public/icons/icon-192.png", rounded, 192],
  ["public/icons/icon-512.png", rounded, 512],
  ["public/icons/icon-maskable-512.png", maskable, 512, { opaque: true }],
  ["public/icons/icon-32.png", rounded, 32],
];
for (const [rel, svg, size, opts] of outputs) {
  const buf = await render(svg, size, opts);
  fs.writeFileSync(path.join(root, rel), buf);
  console.log(`${rel}  ${size}x${size}  ${buf.length} bytes`);
}
const fav = await render(rounded, 32);
fs.writeFileSync(path.join(root, "src/app/favicon.ico"), ico(fav, 32));
console.log(`src/app/favicon.ico  32x32  ${fav.length + 22} bytes`);

const og = await sharp(Buffer.from(card()), { density: 144 })
  .resize(OG_W, OG_H, { kernel: "lanczos3" })
  .flatten({ background: BG })
  .removeAlpha()
  .png({ compressionLevel: 9, palette: true, quality: 100, colours: 64 })
  .toBuffer();
fs.mkdirSync(path.join(root, "public/og"), { recursive: true });
fs.writeFileSync(path.join(root, "public/og/tvlog-card.png"), og);
console.log(`public/og/tvlog-card.png  ${OG_W}x${OG_H}  ${og.length} bytes`);

console.log(`maskable: art scaled ${s.toFixed(3)} into a ${SAFE_RADIUS}px-radius circle`);
