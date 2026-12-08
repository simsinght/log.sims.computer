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

const outputs = [
  ["src/app/apple-icon.png", src, 180, { opaque: true }],
  ["public/icons/icon-192.png", rounded, 192],
  ["public/icons/icon-512.png", rounded, 512],
  ["public/icons/icon-maskable-512.png", maskable, 512, { opaque: true }],
];
for (const [rel, svg, size, opts] of outputs) {
  const buf = await render(svg, size, opts);
  fs.writeFileSync(path.join(root, rel), buf);
  console.log(`${rel}  ${size}x${size}  ${buf.length} bytes`);
}
console.log(`maskable: art scaled ${s.toFixed(3)} into a ${SAFE_RADIUS}px-radius circle`);
