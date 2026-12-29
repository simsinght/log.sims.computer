/**
 * How much of a picture one face takes up: the show page's backdrop pick
 * (src/lib/showBackdrop.ts) steers away from a backdrop that is a
 * head-and-shoulders close-up, which says what the poster beside it
 * already says. Pure apart from reading the cascade once.
 *
 * The detector is pico (Nenad Markus; MIT: assets/face/LICENSE), a cascade
 * of pixel-comparison trees for frontal faces, ported from picojs: its
 * `facefinder` cascade (assets/face/facefinder, from github.com/nenadmarkus/pico
 * rnt/cascades at c2e81f9d) is read from disk the first time, and runs on
 * the greyscale of TMDB's w300 copy that the pick already decodes (a few
 * milliseconds). Profiles, faces turned away, drawn faces often go
 * undetected: then the picture simply doesn't count as a close-up.
 */
import fs from "node:fs";
import path from "node:path";
import { runSteps, runStepsAsync, type Pixels } from "./artSimilarity.ts";

type Classify = (r: number, c: number, s: number, pixels: Uint8Array, ldim: number) => number;

let classify: Classify | null = null;

/** pico's cascade unpacking (picojs `unpack_cascade`). */
function unpackCascade(bytes: Uint8Array): Classify {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 8;
  const tdepth = view.getInt32(p, true);
  p += 4;
  const ntrees = view.getInt32(p, true);
  p += 4;
  const leaves = 2 ** tdepth;
  const tcodes = new Int8Array(ntrees * 4 * leaves);
  const tpreds = new Float32Array(ntrees * leaves);
  const thresh = new Float32Array(ntrees);
  for (let t = 0; t < ntrees; t++) {
    // The tests of the internal nodes (node 0 unused), then the leaves' predictions and the threshold.
    tcodes.set(new Int8Array(bytes.buffer, bytes.byteOffset + p, 4 * leaves - 4), t * 4 * leaves + 4);
    p += 4 * leaves - 4;
    for (let i = 0; i < leaves; i++) {
      tpreds[t * leaves + i] = view.getFloat32(p, true);
      p += 4;
    }
    thresh[t] = view.getFloat32(p, true);
    p += 4;
  }
  return (r, c, s, pixels, ldim) => {
    r *= 256;
    c *= 256;
    let root = 0;
    let o = 0;
    for (let i = 0; i < ntrees; i++) {
      let idx = 1;
      for (let j = 0; j < tdepth; j++) {
        const a = pixels[((r + tcodes[root + 4 * idx] * s) >> 8) * ldim + ((c + tcodes[root + 4 * idx + 1] * s) >> 8)];
        const b = pixels[((r + tcodes[root + 4 * idx + 2] * s) >> 8) * ldim + ((c + tcodes[root + 4 * idx + 3] * s) >> 8)];
        idx = 2 * idx + (a <= b ? 1 : 0);
      }
      o += tpreds[leaves * i + idx - leaves];
      if (o <= thresh[i]) return -1;
      root += 4 * leaves;
    }
    return o - thresh[ntrees - 1];
  };
}

function cascade(): Classify {
  classify ??= unpackCascade(new Uint8Array(fs.readFileSync(path.join(process.cwd(), "assets/face/facefinder"))));
  return classify;
}

type Detection = [row: number, col: number, size: number, score: number];

/** pico's non-maximum suppression (picojs `cluster_detections`). */
function cluster(dets: Detection[], iou = 0.2): Detection[] {
  dets.sort((a, b) => b[3] - a[3]);
  const overlap = (a: Detection, b: Detection) => {
    const r = Math.max(0, Math.min(a[0] + a[2] / 2, b[0] + b[2] / 2) - Math.max(a[0] - a[2] / 2, b[0] - b[2] / 2));
    const c = Math.max(0, Math.min(a[1] + a[2] / 2, b[1] + b[2] / 2) - Math.max(a[1] - a[2] / 2, b[1] - b[2] / 2));
    return (r * c) / (a[2] * a[2] + b[2] * b[2] - r * c);
  };
  const taken = new Array<boolean>(dets.length).fill(false);
  const out: Detection[] = [];
  for (let i = 0; i < dets.length; i++) {
    if (taken[i]) continue;
    let r = 0;
    let c = 0;
    let s = 0;
    let q = 0;
    let n = 0;
    for (let j = i; j < dets.length; j++) {
      if (overlap(dets[i], dets[j]) > iou) {
        taken[j] = true;
        r += dets[j][0];
        c += dets[j][1];
        s += dets[j][2];
        q += dets[j][3];
        n++;
      }
    }
    out.push([r / n, c / n, s / n, q]);
  }
  return out;
}

/** A cluster scoring under this is not taken for a face (picojs's demos use 50 over frames; one still needs less). */
export const FACE_MIN_SCORE = 10;

/** Another face at least this share of the largest one's size makes it a group, not a close-up. */
export const GROUP_RATIO = 0.6;

/**
 * The close-up score: the largest face's height as a share of the
 * picture's height, when that face is the picture's one subject (no other
 * face is GROUP_RATIO of its size); 0 otherwise (no face, small faces, or a
 * group such as a cast line-up). A head-and-shoulders portrait scores about
 * 0.35 or more, a waist-up shot about 0.3, a wide scene 0.15 or less.
 */
export function closeUpScore(img: Pixels): number {
  return scoreOf(runSteps(faceSteps(img)));
}

/** closeUpScore without holding the server (it gives way between scales). */
export async function closeUpScoreAsync(img: Pixels): Promise<number> {
  return scoreOf(await runStepsAsync(faceSteps(img)));
}

type Face = { share: number; score: number; row: number; col: number };

function scoreOf(all: Face[]): number {
  const found = [...all].sort((x, y) => y.share - x.share);
  if (found.length === 0) return 0;
  const [top, ...rest] = found;
  return rest.some((f) => f.share >= GROUP_RATIO * top.share) ? 0 : top.share;
}

/** Every face found: its height as a share of the picture's, and its score. */
export function faces(img: Pixels): Face[] {
  return runSteps(faceSteps(img));
}

/** The face finder, as steps: it pauses after each scale, and each row at the smallest scales. */
function* faceSteps(img: Pixels): Generator<void, Face[]> {
  const { width, height, channels, data } = img;
  const gray = new Uint8Array(width * height);
  for (let i = 0, k = 0; i < gray.length; i++, k += channels) {
    gray[i] = (data[k] * 2 + data[k + 1] * 7 + data[k + 2]) / 10;
  }
  const run = cascade();
  const dets: Detection[] = [];
  const minsize = Math.max(16, Math.round(height * 0.08));
  const maxsize = Math.min(width, height);
  for (let scale = minsize; scale <= maxsize; scale *= 1.1) {
    const step = Math.max(0.1 * scale, 1) | 0;
    const offset = (scale / 2 + 1) | 0;
    for (let r = offset; r <= height - offset; r += step) {
      for (let c = offset; c <= width - offset; c += step) {
        const q = run(r, c, scale, gray, width);
        if (q > 0) dets.push([r, c, scale, q]);
      }
      // A pause after each row at the small scales (thousands of windows a
      // scale); the larger ones pause once a scale.
      if (step <= 2) yield;
    }
    yield;
  }
  return cluster(dets)
    .filter((d) => d[3] >= FACE_MIN_SCORE)
    .map((d) => ({ share: d[2] / height, score: d[3], row: d[0] / height, col: d[1] / width }));
}
