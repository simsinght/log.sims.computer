/**
 * Does a show's backdrop reuse its poster's key art? Pure (no I/O): the
 * pixels come from src/lib/showBackdrop.ts, which decodes TMDB's small
 * copies (w185 poster, w300 backdrops) with sharp.
 *
 * Poster and backdrop differ in shape, and when they share key art one is
 * a crop or reframe of the other (the poster adds sky and a title, the
 * backdrop more scene at the sides). So the score is the best match of a
 * window of the poster against a window of the backdrop of the same shape
 * (SHAPES), each at a few sizes and every position (12% steps). Each window
 * is boiled down to a small grid (GRID cells across), less its best-fit
 * plane (so a plain sky or sunset gradient can't match another), and
 * compared with normalised cross-correlation on luminance and on two
 * colour-opponent channels: a match needs the same layout of light and dark
 * *and* of colour (colour weighed by how much of it both windows have,
 * COLOUR_FULL; what it can't say counts as UNKNOWN_COLOUR); brightness and contrast changes don't matter. 1 is
 * identical, around 0.5 or less unrelated. About 100ms of CPU per pair.
 *
 * The one side effect: runStepsAsync counts its step time (../metrics).
 */
import { count, peak } from "./metrics/counters.ts";

export interface Pixels {
  /** RGB or RGBA, row-major. */
  data: Uint8Array | Buffer;
  width: number;
  height: number;
  channels: number;
}

/** Cells across a window's grid (rows follow its aspect ratio). */
const GRID = 12;
/**
 * The window shapes compared (width / height): the poster's own 2:3, its
 * upper or middle part (3:4, 10:9), and the backdrop's 16:9 (the backdrop
 * a close-up of part of the poster).
 */
const SHAPES = [2 / 3, 3 / 4, 10 / 9, 16 / 9];
/** Window sizes, as fractions of the largest window of that shape that fits. */
const POSTER_SCALES = [1, 0.8, 0.62];
const BACKDROP_SCALES = [1, 0.85, 0.7, 0.55];
/** Window positions step by this share of the window's own size. */
const STEP = 0.12;
/** A channel whose detail (RMS, 0-255 scale) is under this is flat: it counts as zero. */
const MIN_DETAIL = 6;
/** Luminance counts this much; the two colour channels share the rest. */
const LUMA_WEIGHT = 0.6;
/**
 * Colour counts in full only when both windows have at least this much
 * colour detail (RMS of the colour channels, 0-255 scale, after the plane);
 * with less, its correlation counts that much less and the rest of its share
 * is UNKNOWN_COLOUR instead. Near-greyscale art (Psycho-Pass's poster: ink
 * figures on white) has colour channels of little but noise, which pulled
 * a re-cropped copy of it under the bar; but a near-monochrome picture must
 * not pass on luminance alone either (Westworld's flat desert skyline
 * against its skull poster): colour that can't be read is neither for nor
 * against, so it counts as an unrelated pair's typical agreement, and the
 * luminance has to carry the rest (about 0.8 of it to reach the bar).
 */
const COLOUR_FULL = 10;
const UNKNOWN_COLOUR = 0.5;

type Signature = { l: Float64Array; a: Float64Array; b: Float64Array; colour: number };

/** A window's grid signature: mean L, a, b per cell, each zero-mean, unit-norm. */
function signature(img: Pixels, x0: number, y0: number, w: number, h: number, gw: number, gh: number): Signature {
  const n = gw * gh;
  const l = new Float64Array(n);
  const a = new Float64Array(n);
  const b = new Float64Array(n);
  const { data, width, channels } = img;
  // 3x3 samples per cell: enough for a box average at these sizes.
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      let sl = 0;
      let sa = 0;
      let sb = 0;
      for (let sy = 0; sy < 3; sy++) {
        for (let sx = 0; sx < 3; sx++) {
          const px = Math.min(width - 1, Math.floor(x0 + ((gx + (sx + 0.5) / 3) * w) / gw));
          const py = Math.min(img.height - 1, Math.floor(y0 + ((gy + (sy + 0.5) / 3) * h) / gh));
          const i = (py * width + px) * channels;
          const r = data[i];
          const g = data[i + 1];
          const bl = data[i + 2];
          sl += 0.299 * r + 0.587 * g + 0.114 * bl;
          sa += r - g;
          sb += (r + g) / 2 - bl;
        }
      }
      const k = gy * gw + gx;
      l[k] = sl / 9;
      a[k] = sa / 9;
      b[k] = sb / 9;
    }
  }
  const ad = detrend(a, gw, gh);
  const bd = detrend(b, gw, gh);
  // The colour detail, read before normalising.
  const colour = Math.max(rms(ad), rms(bd));
  return { l: normalise(detrend(l, gw, gh)), a: normalise(ad), b: normalise(bd), colour };
}

/**
 * Less the best-fit plane (a + bx + cy): a smooth gradient (a sky, a
 * sunset, a vignette) says nothing about whether two pictures are the same
 * art, and would otherwise match any other gradient.
 */
function detrend(v: Float64Array, gw: number, gh: number): Float64Array {
  // x and y centred, so the three fits are independent.
  const cx = (gw - 1) / 2;
  const cy = (gh - 1) / 2;
  let mean = 0;
  let sx = 0;
  let sy = 0;
  let xx = 0;
  let yy = 0;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const val = v[y * gw + x];
      mean += val;
      sx += val * (x - cx);
      sy += val * (y - cy);
      xx += (x - cx) ** 2;
      yy += (y - cy) ** 2;
    }
  }
  mean /= v.length;
  const bx = xx ? sx / xx : 0;
  const by = yy ? sy / yy : 0;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) v[y * gw + x] -= mean + bx * (x - cx) + by * (y - cy);
  return v;
}

/** Zero mean, unit length; a flat channel (no variation) stays all zero. */
function normalise(v: Float64Array): Float64Array {
  let mean = 0;
  for (const x of v) mean += x;
  mean /= v.length;
  let ss = 0;
  for (let i = 0; i < v.length; i++) {
    v[i] -= mean;
    ss += v[i] * v[i];
  }
  // Below this the channel is flat (one colour): it says nothing.
  const norm = Math.sqrt(ss);
  if (norm / Math.sqrt(v.length) < MIN_DETAIL) v.fill(0);
  else for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

function dot(x: Float64Array, y: Float64Array): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * y[i];
  return s;
}

/** The pair's score, given its luminance correlation `l` (dot(p.l, q.l)). */
function compareWithLuma(p: Signature, q: Signature, l: number): number {
  const c = (dot(p.a, q.a) + dot(p.b, q.b)) / 2;
  const wc = (1 - LUMA_WEIGHT) * Math.min(1, Math.min(p.colour, q.colour) / COLOUR_FULL);
  return LUMA_WEIGHT * l + wc * c + (1 - LUMA_WEIGHT - wc) * UNKNOWN_COLOUR;
}

/** Root mean square about the mean. */
function rms(v: Float64Array): number {
  let m = 0;
  for (const x of v) m += x;
  m /= v.length;
  let ss = 0;
  for (const x of v) ss += (x - m) ** 2;
  return Math.sqrt(ss / v.length);
}

/** Every window of one shape at the given sizes, as grid signatures. */
type Win = Signature & { box: [number, number, number, number] };
// Window signatures computed between pauses (a slow CPU spends ~1ms each).
const WINDOWS_PER_STEP = 16;
function* windows(img: Pixels, shape: number, scales: number[], gw: number, gh: number): Generator<void, Win[]> {
  const out: Win[] = [];
  // The largest window of this shape that fits.
  const fullH = Math.min(img.height, img.width / shape);
  for (const scale of scales) {
    const h = fullH * scale;
    const w = h * shape;
    const stepX = Math.max(1, w * STEP);
    const stepY = Math.max(1, h * STEP);
    for (let y = 0; y + h <= img.height + 0.5; y += stepY) {
      for (let x = 0; x + w <= img.width + 0.5; x += stepX) {
        const ww = Math.min(w, img.width - x);
        const hh = Math.min(h, img.height - y);
        out.push({ ...signature(img, x, y, ww, hh, gw, gh), box: [x, y, ww, hh].map(Math.round) as Win["box"] });
        if (out.length % WINDOWS_PER_STEP === 0) yield;
      }
    }
  }
  return out;
}

/**
 * How much the backdrop looks like (a reframe of) the poster: the best
 * match between a poster window and a backdrop window of the same shape,
 * -1..1 (see SAME_ART_THRESHOLD).
 */
export function artSimilarity(poster: Pixels, backdrop: Pixels): number {
  return artMatch(poster, backdrop).score;
}

type Match = { score: number; poster: number[]; backdrop: number[] };

/**
 * The search, as steps: it pauses after each poster window's comparisons
 * and every WINDOWS_PER_STEP window signatures (a few ms of work each, even
 * on a slow CPU), so artSimilarityAsync can let other requests
 * run in between. A pair the luminance alone can't lift over the best so far
 * (its colour and unread share can add at most 1 - LUMA_WEIGHT) is skipped
 * without the colour comparisons: the same answer, about half the work.
 */
function* matchSteps(poster: Pixels, backdrop: Pixels): Generator<void, Match> {
  let best = -1;
  let at: { poster: number[]; backdrop: number[] } = { poster: [], backdrop: [] };
  for (const shape of SHAPES) {
    const gw = GRID;
    const gh = Math.max(5, Math.round(GRID / shape));
    const ps = yield* windows(poster, shape, POSTER_SCALES, gw, gh);
    const bs = yield* windows(backdrop, shape, BACKDROP_SCALES, gw, gh);
    for (const p of ps) {
      for (const q of bs) {
        const l = dot(p.l, q.l);
        if (LUMA_WEIGHT * l + (1 - LUMA_WEIGHT) <= best) continue;
        const s = compareWithLuma(p, q, l);
        if (s > best) {
          best = s;
          at = { poster: p.box, backdrop: q.box };
        }
      }
      yield;
    }
  }
  return { score: best, ...at };
}

/** artSimilarity with the windows that matched best (poster, backdrop: x, y, w, h). */
export function artMatch(poster: Pixels, backdrop: Pixels): Match {
  return runSteps(matchSteps(poster, backdrop));
}

/**
 * artSimilarity without holding the server: the search gives way to other
 * work between its steps (setImmediate), so a slow CPU still answers other
 * requests, and a page's wait for it (showBackdrop's budget) is honoured.
 */
export async function artSimilarityAsync(poster: Pixels, backdrop: Pixels): Promise<number> {
  return (await runStepsAsync(matchSteps(poster, backdrop))).score;
}

/** Runs a stepped computation to the end. */
export function runSteps<T>(steps: Generator<void, T>): T {
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
  }
}

/**
 * Runs a stepped computation to the end, giving way to other work between
 * steps. Each step holds the event loop, so its time is counted: summed in
 * `backdrop.stepMs` (the picker's main-thread CPU), the longest in the
 * `backdrop.stepMaxMs` peak (a step that grows shows there before it shows
 * as an event-loop stall). Timings only.
 */
export async function runStepsAsync<T>(steps: Generator<void, T>): Promise<T> {
  let total = 0;
  try {
    for (;;) {
      const t0 = performance.now();
      const r = steps.next();
      const ms = performance.now() - t0;
      total += ms;
      peak("backdrop.stepMaxMs", ms);
      if (r.done) return r.value;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  } finally {
    count("backdrop.stepMs", total);
  }
}

/**
 * At or over this, the backdrop counts as the poster's art. From 71 shows
 * by eye (scripts/backdrop-pick-check.ts has the numbers): every repeat
 * that is a re-crop scores at least 0.68; a few different-art pairs do too
 * (Mr. Robot 0.73), which Sim accepts: missing an obvious repeat is the
 * worse error, and the replacement must be a good backdrop anyway.
 */
export const SAME_ART_THRESHOLD = 0.68;

export interface BackdropCandidate {
  filePath: string;
  /** TMDB's iso_639_1: null for a language-less (textless) one. */
  language: string | null;
  voteAverage: number;
  voteCount: number;
  aspectRatio: number;
  /** Pixels across the original. */
  width: number;
}

/**
 * Candidates worth measuring, best first: 16:9, at least MIN_WIDTH across
 * and MIN_VOTES votes; textless before titled, then the best voted, then
 * the most votes.
 */
export function rankBackdropCandidates(list: BackdropCandidate[], exclude: string): BackdropCandidate[] {
  return list
    .filter((c) => c.filePath !== exclude && c.voteCount >= MIN_VOTES && c.width >= MIN_WIDTH && Math.abs(c.aspectRatio - 16 / 9) < 0.03)
    .sort(
      (x, y) =>
        Number(x.language !== null) - Number(y.language !== null) ||
        y.voteAverage - x.voteAverage ||
        y.voteCount - x.voteCount,
    );
}
/** Fewer votes than this: not a candidate (unrated uploads are often stills or odd crops). */
export const MIN_VOTES = 2;
/** Narrower originals are left out (soft on a phone at 3x). */
export const MIN_WIDTH = 1920;

/** A season that premiered within this many days (or is still to come) makes the default backdrop current art. */
export const FRESH_DAYS = 183;

/**
 * Is TMDB's default backdrop likely the show's current promotional art? Yes
 * when an episode is scheduled (`nextToAir`) or a regular season premiered
 * within FRESH_DAYS of `today` or is dated later. TMDB's images carry no
 * season or date, so this is what dates them: a show between seasons keeps
 * its new key art even when it repeats a poster (Edgerunners' season 2).
 */
export function freshBackdrop(
  show: { nextToAir: unknown; seasons: { seasonNumber: number; airDate: string | null }[] },
  today: string,
): boolean {
  if (show.nextToAir) return true;
  const cutoff = new Date(Date.parse(`${today}T00:00:00Z`) - FRESH_DAYS * 86_400_000).toISOString().slice(0, 10);
  return show.seasons.some((s) => s.seasonNumber >= 1 && s.airDate !== null && s.airDate >= cutoff);
}

/**
 * At or over this close-up score (src/lib/faceCloseUp.ts: one face, its
 * height that share of the picture's), a backdrop is a head-and-shoulders
 * portrait of one person: the poster's job already. The bar sits just
 * under the portraits in a 99-show sample (0.35 and up) and over the
 * waist-up shots (about 0.3).
 */
export const CLOSE_UP_THRESHOLD = 0.32;

/** A backdrop as the pick sees it: like the poster (artSimilarity), and how much one face fills it. */
export interface MeasuredBackdrop {
  similarity: number;
  closeUp: number;
}

/**
 * Which candidate (index into `candidates`, best first) to show instead of
 * the default, or null to keep it. The default is replaced when it repeats
 * the poster's art or is a one-face close-up. The choice: the first
 * candidate that is neither; failing that, for a default that repeats the
 * poster, the least close-up of the candidates that don't (earlier first
 * on a tie); otherwise the default stays.
 */
export function chooseBackdrop(def: MeasuredBackdrop, candidates: MeasuredBackdrop[]): number | null {
  const similar = def.similarity >= SAME_ART_THRESHOLD;
  if (!similar && def.closeUp < CLOSE_UP_THRESHOLD) return null;
  const both = candidates.findIndex((c) => c.similarity < SAME_ART_THRESHOLD && c.closeUp < CLOSE_UP_THRESHOLD);
  if (both >= 0) return both;
  if (!similar) return null;
  let best: number | null = null;
  candidates.forEach((c, i) => {
    if (c.similarity < SAME_ART_THRESHOLD && (best === null || c.closeUp < candidates[best].closeUp)) best = i;
  });
  return best;
}

