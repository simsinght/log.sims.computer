/**
 * Just enough PNG decoding for the link-preview renderer: the 8-bit,
 * non-interlaced RGBA (or RGB) image @vercel/og's resvg writes → raw RGBA
 * pixels, so ./jpeg.ts can re-encode it (a photo backdrop as PNG is ~1 MB;
 * as JPEG ~100 KB). Anything else throws. Node built-ins only (strip-types).
 */
import zlib from "node:zlib";

export interface Rgba {
  width: number;
  height: number;
  /** width * height * 4 bytes, row-major RGBA. */
  data: Uint8Array;
}

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
// Far above the 1200x630 cards; refuses a decompression bomb outright.
const MAX_PIXELS = 4096 * 4096;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(buf: Uint8Array): Rgba {
  if (buf.length < 8 || SIGNATURE.some((b, i) => buf[i] !== b)) throw new Error("not a PNG");
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let pos = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Uint8Array[] = [];
  while (pos + 8 <= buf.length) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (body.length !== len) throw new Error("truncated PNG");
    if (type === "IHDR") {
      width = view.getUint32(pos + 8);
      height = view.getUint32(pos + 12);
      const depth = body[8];
      const color = body[9];
      const interlace = body[12];
      if (depth !== 8 || interlace !== 0 || (color !== 6 && color !== 2)) throw new Error("unsupported PNG");
      channels = color === 6 ? 4 : 3;
      if (!width || !height || width * height > MAX_PIXELS) throw new Error("unsupported PNG size");
    } else if (type === "IDAT") {
      idat.push(body);
    } else if (type === "IEND") {
      break;
    }
    pos += 12 + len;
  }
  if (!channels) throw new Error("no IHDR");
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height + 1 });
  if (raw.length < (stride + 1) * height) throw new Error("short PNG data");

  const out = new Uint8Array(width * height * 4);
  let prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) v += paeth(a, b, c);
      else if (filter !== 0) throw new Error("bad PNG filter");
      cur[x] = v & 255;
    }
    const o = y * width * 4;
    if (channels === 4) out.set(cur, o);
    else {
      for (let x = 0; x < width; x++) {
        out[o + x * 4] = cur[x * 3];
        out[o + x * 4 + 1] = cur[x * 3 + 1];
        out[o + x * 4 + 2] = cur[x * 3 + 2];
        out[o + x * 4 + 3] = 255;
      }
    }
    const t = prev;
    prev = cur;
    cur = t;
  }
  return { width, height, data: out };
}
