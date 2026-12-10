/**
 * A small baseline JPEG encoder (4:4:4, the standard Annex K quantisation and
 * Huffman tables, float AAN forward DCT), so a link-preview card with a photo
 * backdrop is ~100 KB instead of the ~1 MB PNG @vercel/og writes, without
 * sharp or any other runtime dependency. No chroma subsampling: the cards'
 * text edges stay clean. Alpha is dropped (composited on black: the cards are
 * opaque anyway). ~40 ms for a 1200x630 card on an M-series core.
 *
 * Structure follows the long-standing public-domain-style JPEGEncoder port
 * (jpeg-js); written fresh here as erasable TS with no imports.
 */
import type { Rgba } from "./png.ts";

const ZIGZAG = [
  0, 1, 5, 6, 14, 15, 27, 28, 2, 4, 7, 13, 16, 26, 29, 42, 3, 8, 12, 17, 25, 30, 41, 43, 9, 11, 18, 24, 31, 40, 44,
  53, 10, 19, 23, 32, 39, 45, 52, 54, 20, 22, 33, 38, 46, 51, 55, 60, 21, 34, 37, 47, 50, 56, 59, 61, 35, 36, 48, 49,
  57, 58, 62, 63,
];

// Annex K.1, natural (row-major) order.
const Y_QT = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51,
  87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101,
  72, 92, 95, 98, 112, 100, 103, 99,
];
const C_QT = [
  17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99,
  99, 99, 99, ...new Array(32).fill(99),
];

// Annex K.3: [count of codes of each length 1..16], values.
const DC_Y_COUNTS = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
const DC_C_COUNTS = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
const DC_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_Y_COUNTS = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_Y_VALUES = [
  0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14,
  0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09,
  0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a,
  0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65,
  0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88,
  0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9,
  0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca,
  0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea,
  0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];
const AC_C_COUNTS = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const AC_C_VALUES = [
  0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32,
  0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16,
  0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39,
  0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64,
  0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86,
  0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
  0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8,
  0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9,
  0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
];

const AAN = [1.0, 1.387039845, 1.306562965, 1.175875602, 1.0, 0.785694958, 0.5411961, 0.275899379];

/** Huffman code per symbol: [code, length]. */
function huffman(counts: number[], values: number[]): [number, number][] {
  const table: [number, number][] = [];
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len++) {
    for (let j = 0; j < counts[len - 1]; j++) table[values[k++]] = [code++, len];
    code *= 2;
  }
  return table;
}

const HT_DC_Y = huffman(DC_Y_COUNTS, DC_VALUES);
const HT_DC_C = huffman(DC_C_COUNTS, DC_VALUES);
const HT_AC_Y = huffman(AC_Y_COUNTS, AC_Y_VALUES);
const HT_AC_C = huffman(AC_C_COUNTS, AC_C_VALUES);

/** Quality 1..100 → [table in zigzag order (for DQT), divisor table in natural order (for the DCT)]. */
function tables(base: number[], quality: number): { zz: Uint8Array; fd: Float64Array } {
  const q = Math.min(100, Math.max(1, Math.round(quality)));
  const scale = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  const zz = new Uint8Array(64);
  for (let i = 0; i < 64; i++) {
    zz[ZIGZAG[i]] = Math.min(255, Math.max(1, Math.floor((base[i] * scale + 50) / 100)));
  }
  const fd = new Float64Array(64);
  for (let row = 0, k = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++, k++) fd[k] = 1 / (zz[ZIGZAG[k]] * AAN[row] * AAN[col] * 8);
  }
  return { zz, fd };
}

function category(v: number): number {
  let a = v < 0 ? -v : v;
  let n = 0;
  while (a) {
    n++;
    a >>= 1;
  }
  return n;
}

/** Forward DCT in place (AAN, float), then quantise into `out` in zigzag order. */
function fdctQuant(d: Float64Array, fd: Float64Array, out: Int32Array): void {
  for (let pass = 0; pass < 2; pass++) {
    const step = pass === 0 ? 1 : 8;
    const next = pass === 0 ? 8 : 1;
    for (let i = 0; i < 8; i++) {
      const o = i * next;
      const d0 = d[o];
      const d1 = d[o + step];
      const d2 = d[o + 2 * step];
      const d3 = d[o + 3 * step];
      const d4 = d[o + 4 * step];
      const d5 = d[o + 5 * step];
      const d6 = d[o + 6 * step];
      const d7 = d[o + 7 * step];
      const t0 = d0 + d7;
      const t7 = d0 - d7;
      const t1 = d1 + d6;
      const t6 = d1 - d6;
      const t2 = d2 + d5;
      const t5 = d2 - d5;
      const t3 = d3 + d4;
      const t4 = d3 - d4;
      let t10 = t0 + t3;
      const t13 = t0 - t3;
      let t11 = t1 + t2;
      let t12 = t1 - t2;
      d[o] = t10 + t11;
      d[o + 4 * step] = t10 - t11;
      const z1 = (t12 + t13) * 0.707106781;
      d[o + 2 * step] = t13 + z1;
      d[o + 6 * step] = t13 - z1;
      t10 = t4 + t5;
      t11 = t5 + t6;
      t12 = t6 + t7;
      const z5 = (t10 - t12) * 0.382683433;
      const z2 = 0.5411961 * t10 + z5;
      const z4 = 1.306562965 * t12 + z5;
      const z3 = t11 * 0.707106781;
      const z11 = t7 + z3;
      const z13 = t7 - z3;
      d[o + 5 * step] = z13 + z2;
      d[o + 3 * step] = z13 - z2;
      d[o + step] = z11 + z4;
      d[o + 7 * step] = z11 - z4;
    }
  }
  for (let i = 0; i < 64; i++) {
    const v = d[i] * fd[i];
    out[ZIGZAG[i]] = v > 0 ? Math.floor(v + 0.5) : Math.ceil(v - 0.5);
  }
}

class Bits {
  buf: Uint8Array;
  len = 0;
  private acc = 0;
  private n = 0;
  constructor(size: number) {
    this.buf = new Uint8Array(size);
  }
  byte(b: number): void {
    if (this.len >= this.buf.length) {
      const bigger = new Uint8Array(this.buf.length * 2);
      bigger.set(this.buf);
      this.buf = bigger;
    }
    this.buf[this.len++] = b;
  }
  bytes(bs: ArrayLike<number>): void {
    for (let i = 0; i < bs.length; i++) this.byte(bs[i]);
  }
  word(w: number): void {
    this.byte((w >> 8) & 255);
    this.byte(w & 255);
  }
  bits(code: number, length: number): void {
    for (let i = length - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((code >> i) & 1);
      if (++this.n === 8) {
        this.byte(this.acc);
        if (this.acc === 0xff) this.byte(0);
        this.acc = 0;
        this.n = 0;
      }
    }
  }
  flush(): void {
    if (this.n > 0) this.bits((1 << (8 - this.n)) - 1, 8 - this.n);
  }
}

function writeHeaders(w: Bits, width: number, height: number, yq: Uint8Array, cq: Uint8Array): void {
  w.word(0xffd8);
  // APP0 JFIF
  w.word(0xffe0);
  w.word(16);
  w.bytes([0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  // DQT
  w.word(0xffdb);
  w.word(132);
  w.byte(0);
  w.bytes(yq);
  w.byte(1);
  w.bytes(cq);
  // SOF0
  w.word(0xffc0);
  w.word(17);
  w.byte(8);
  w.word(height);
  w.word(width);
  w.bytes([3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  // DHT
  w.word(0xffc4);
  w.word(418);
  for (const [cls, counts, values] of [
    [0x00, DC_Y_COUNTS, DC_VALUES],
    [0x10, AC_Y_COUNTS, AC_Y_VALUES],
    [0x01, DC_C_COUNTS, DC_VALUES],
    [0x11, AC_C_COUNTS, AC_C_VALUES],
  ] as [number, number[], number[]][]) {
    w.byte(cls);
    w.bytes(counts);
    w.bytes(values);
  }
  // SOS
  w.word(0xffda);
  w.word(12);
  w.bytes([3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 0x3f, 0]);
}

function encodeBlock(
  w: Bits,
  d: Float64Array,
  fd: Float64Array,
  q: Int32Array,
  prevDc: number,
  dc: [number, number][],
  ac: [number, number][],
): number {
  fdctQuant(d, fd, q);
  const diff = q[0] - prevDc;
  if (diff === 0) w.bits(dc[0][0], dc[0][1]);
  else {
    const c = category(diff);
    w.bits(dc[c][0], dc[c][1]);
    w.bits(diff < 0 ? diff + (1 << c) - 1 : diff, c);
  }
  let end = 63;
  while (end > 0 && q[end] === 0) end--;
  if (end === 0) {
    w.bits(ac[0][0], ac[0][1]);
    return q[0];
  }
  let i = 1;
  while (i <= end) {
    const start = i;
    while (q[i] === 0 && i <= end) i++;
    let zeros = i - start;
    if (zeros >= 16) {
      for (let k = 0; k < zeros >> 4; k++) w.bits(ac[0xf0][0], ac[0xf0][1]);
      zeros &= 15;
    }
    const v = q[i];
    const c = category(v);
    const sym = ac[(zeros << 4) + c];
    w.bits(sym[0], sym[1]);
    w.bits(v < 0 ? v + (1 << c) - 1 : v, c);
    i++;
  }
  if (end !== 63) w.bits(ac[0][0], ac[0][1]);
  return q[0];
}

/** RGBA pixels → a baseline JPEG. `quality` 1..100 (IJG scale). */
export function encodeJpeg(img: Rgba, quality = 82): Uint8Array {
  const { width, height, data } = img;
  const yt = tables(Y_QT, quality);
  const ct = tables(C_QT, quality);
  const w = new Bits(Math.max(4096, (width * height) >> 1));
  writeHeaders(w, width, height, yt.zz, ct.zz);

  const Y = new Float64Array(64);
  const U = new Float64Array(64);
  const V = new Float64Array(64);
  const q = new Int32Array(64);
  let dcY = 0;
  let dcU = 0;
  let dcV = 0;
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let k = 0; k < 64; k++) {
        // Edge blocks repeat the last row / column.
        const x = Math.min(bx + (k & 7), width - 1);
        const y = Math.min(by + (k >> 3), height - 1);
        const p = (y * width + x) * 4;
        const a = data[p + 3] / 255;
        const r = data[p] * a;
        const g = data[p + 1] * a;
        const b = data[p + 2] * a;
        Y[k] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
        U[k] = -0.16874 * r - 0.33126 * g + 0.5 * b;
        V[k] = 0.5 * r - 0.41869 * g - 0.08131 * b;
      }
      dcY = encodeBlock(w, Y, yt.fd, q, dcY, HT_DC_Y, HT_AC_Y);
      dcU = encodeBlock(w, U, ct.fd, q, dcU, HT_DC_C, HT_AC_C);
      dcV = encodeBlock(w, V, ct.fd, q, dcV, HT_DC_C, HT_AC_C);
    }
  }
  w.flush();
  w.word(0xffd9);
  return w.buf.slice(0, w.len);
}
