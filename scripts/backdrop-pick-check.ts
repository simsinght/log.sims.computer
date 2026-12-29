/**
 * The show page's backdrop pick (src/lib/artSimilarity.ts, used by
 * src/lib/showBackdrop.ts): a backdrop that is the poster's key art again
 * scores over SAME_ART_THRESHOLD, different art and look-alike gradients
 * under it, and the candidates rank textless first. Synthetic pictures, no
 * network. Run: node scripts/backdrop-pick-check.ts.
 *
 * The threshold came from 71 shows (TMDB's w185 poster against its default
 * w300 backdrop, labelled by eye), Sim's call being that missing an
 * obvious repeat is worse than swapping a backdrop that only looks alike:
 * the same key art scored The Office 0.97, Mandalorian 0.97, Supernatural
 * 0.97, Wednesday 0.95, Attack on Titan 0.94, Squid Game 0.93, Loki 0.92,
 * White Lotus 0.89, The Crown 0.89, Black Mirror 0.87, Only Murders 0.86,
 * Kohrra 0.83, Atlanta 0.83, Rick and Morty 0.82, Chernobyl 0.76,
 * Westworld 0.72, Fleabag 0.69, Euphoria 0.69, Lost 0.68 (all over 0.68);
 * missed: Twin Peaks 0.60 and House of the Dragon 0.43 (re-composed, not
 * re-cropped). Different art over the bar: Mr. Robot 0.73 (dark hood on
 * black vs a dark jumper on red) and Fullmetal Alchemist 0.68; just under
 * it Dexter 0.68, Stranger Things 0.68, Reacher 0.66, The Witcher 0.66.
 * Re-checked on 100 shows with colour weighed by what both pictures have:
 * Psycho-Pass (ink on white, re-cropped) now 0.72 and switched; Westworld's
 * desert skyline 0.62 as a candidate (kept); Wizards Beyond Waverly Place
 * (0.65, a repeat) still missed among different-art pairs at 0.66-0.68.
 */
import fs from "node:fs";
import { counterTotals, takePeaks } from "../src/lib/metrics/counters.ts";
import {
  artSimilarity,
  artSimilarityAsync,
  chooseBackdrop,
  CLOSE_UP_THRESHOLD,
  freshBackdrop,
  rankBackdropCandidates,
  SAME_ART_THRESHOLD,
  type Pixels,
} from "../src/lib/artSimilarity.ts";
import { closeUpScore, closeUpScoreAsync } from "../src/lib/faceCloseUp.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

// A small deterministic PRNG, so the pictures are the same every run.
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** A "scene": a gradient ground with coloured blobs, RGB. */
function scene(width: number, height: number, seed: number, blobs = 14): Pixels {
  const r = rng(seed);
  const data = new Uint8Array(width * height * 3);
  const g0 = [r() * 255, r() * 255, r() * 255];
  const g1 = [r() * 255, r() * 255, r() * 255];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const t = y / height;
      for (let c = 0; c < 3; c++) data[(y * width + x) * 3 + c] = g0[c] * (1 - t) + g1[c] * t;
    }
  for (let i = 0; i < blobs; i++) {
    const cx = r() * width;
    const cy = r() * height;
    const rx = (0.05 + r() * 0.15) * width;
    const ry = (0.05 + r() * 0.2) * height;
    const col = [r() * 255, r() * 255, r() * 255];
    for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(height, cy + ry); y++)
      for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(width, cx + rx); x++)
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) data.set(col, (y * width + x) * 3);
  }
  return { data, width, height, channels: 3 };
}

/** A region of `img` resampled (nearest) to w x h. */
function crop(img: Pixels, x0: number, y0: number, cw: number, ch: number, w: number, h: number): Pixels {
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor(x0 + ((x + 0.5) * cw) / w));
      const sy = Math.min(img.height - 1, Math.floor(y0 + ((y + 0.5) * ch) / h));
      const i = (sy * img.width + sx) * img.channels;
      data.set([img.data[i], img.data[i + 1], img.data[i + 2]], (y * w + x) * 3);
    }
  return { data, width: w, height: h, channels: 3 };
}

/** A title band across the poster's lower part (white on the art). */
function withTitle(p: Pixels): Pixels {
  const data = Uint8Array.from(p.data);
  for (let y = Math.floor(p.height * 0.8); y < Math.floor(p.height * 0.88); y++)
    for (let x = Math.floor(p.width * 0.1); x < Math.floor(p.width * 0.9); x++) if ((x >> 3) % 2 === 0) data.set([245, 245, 245], (y * p.width + x) * 3);
  return { ...p, data };
}

const SW = 900;
const SH = 700;
for (const seed of [1, 7, 42]) {
  const world = scene(SW, SH, seed);
  // The backdrop: a wide band of the scene; the poster: a taller, narrower
  // part of it, overlapping, with a title.
  const backdrop = crop(world, 0, 150, SW, SW * (9 / 16), 300, 169);
  const poster = withTitle(crop(world, 300, 60, 380, 570, 185, 278));
  const same = artSimilarity(poster, backdrop);
  check(`seed ${seed}: the poster's art as the backdrop scores over the threshold (${same.toFixed(2)})`, same >= SAME_ART_THRESHOLD, same);
  const other = crop(scene(SW, SH, seed + 1000), 0, 150, SW, SW * (9 / 16), 300, 169);
  const diff = artSimilarity(poster, other);
  check(`seed ${seed}: different art scores under it (${diff.toFixed(2)})`, diff < SAME_ART_THRESHOLD, diff);
}

// Near-greyscale art (ink on white, as Psycho-Pass): the colour channels
// are mostly noise, and must not pull a re-cropped copy under the bar.
{
  const grey = (img: Pixels, noiseSeed: number, noise: number): Pixels => {
    const r = rng(noiseSeed);
    const data = new Uint8Array(img.width * img.height * 3);
    for (let i = 0; i < img.width * img.height; i++) {
      const l = 0.3 * img.data[i * 3] + 0.59 * img.data[i * 3 + 1] + 0.11 * img.data[i * 3 + 2];
      for (let c = 0; c < 3; c++) data[i * 3 + c] = Math.max(0, Math.min(255, l + (r() - 0.5) * noise));
    }
    return { ...img, data };
  };
  const world = scene(SW, SH, 11);
  const backdrop = grey(crop(world, 0, 150, SW, SW * (9 / 16), 300, 169), 1, 24);
  const poster = withTitle(grey(crop(world, 300, 60, 380, 570, 185, 278), 2, 24));
  const s1 = artSimilarity(poster, backdrop);
  check(`greyscale art with colour noise, re-cropped: still the same art (${s1.toFixed(2)})`, s1 >= SAME_ART_THRESHOLD, s1);
  const s2 = artSimilarity(poster, grey(crop(scene(SW, SH, 1011), 0, 150, SW, SW * (9 / 16), 300, 169), 3, 24));
  check(`greyscale, different art: under it (${s2.toFixed(2)})`, s2 < SAME_ART_THRESHOLD, s2);
}

// Westworld's shape: a near-monochrome picture with little in it (a few
// soft shapes in an even orange haze) against a near-greyscale poster of
// something else. Colour can't vouch either way, so luminance alone must
// not carry a loose match over the bar (before UNKNOWN_COLOUR it did).
{
  const tint = (img: Pixels): Pixels => {
    const data = new Uint8Array(img.data.length);
    for (let i = 0; i < img.width * img.height; i++) {
      const l = 0.3 * img.data[i * 3] + 0.59 * img.data[i * 3 + 1] + 0.11 * img.data[i * 3 + 2];
      data.set([Math.min(255, l * 0.5 + 128), l * 0.45 + 90, l * 0.4 + 70], i * 3);
    }
    return { ...img, data };
  };
  const grey = (img: Pixels): Pixels => {
    const data = new Uint8Array(img.data.length);
    for (let i = 0; i < img.width * img.height; i++) {
      const l = 0.3 * img.data[i * 3] + 0.59 * img.data[i * 3 + 1] + 0.11 * img.data[i * 3 + 2];
      data.set([l, l, l], i * 3);
    }
    return { ...img, data };
  };
  for (const seed of [21, 22, 23]) {
    const haze = tint(crop(scene(SW, SH, seed, 3), 0, 150, SW, SW * (9 / 16), 300, 169));
    const poster = withTitle(grey(crop(scene(SW, SH, seed + 500), 300, 60, 380, 570, 185, 278)));
    const w = artSimilarity(poster, haze);
    check(`seed ${seed}: a sparse near-monochrome scene against a greyscale poster of something else: under the bar (${w.toFixed(2)})`, w < SAME_ART_THRESHOLD, w);
  }
}

// Two pictures that share only a smooth sky gradient (no blobs): not the same art.
{
  const sky = (seed: number, w: number, h: number) => scene(w, h, seed, 0);
  const g = artSimilarity(sky(5, 185, 278), sky(5, 300, 169));
  check(`gradients alone don't match (${g.toFixed(2)})`, g < SAME_ART_THRESHOLD, g);
}

// Ranking: 16:9 and wide enough only, the default left out, textless first,
// enough votes before few, then the vote average.
{
  const c = (filePath: string, language: string | null, voteAverage: number, voteCount: number, aspectRatio = 1.778, width = 3840) => ({
    filePath,
    language,
    voteAverage,
    voteCount,
    aspectRatio,
    width,
  });
  const ranked = rankBackdropCandidates(
    [
      c("/default.jpg", null, 9, 50),
      c("/en.jpg", "en", 8, 30),
      c("/low.jpg", null, 9.5, 1),
      c("/good.jpg", null, 6, 12),
      c("/better.jpg", null, 7, 4),
      c("/square.jpg", null, 10, 99, 1),
      c("/small.jpg", null, 10, 99, 1.778, 1280),
    ],
    "/default.jpg",
  ).map((x) => x.filePath);
  check("candidates: textless by votes, then titled; no default, few votes, odd shapes or small ones", JSON.stringify(ranked) === JSON.stringify(["/better.jpg", "/good.jpg", "/en.jpg"]), ranked);
}

// Fresh art: a season airing or premiered within FRESH_DAYS keeps the default.
{
  const season = (n: number, airDate: string | null) => ({ seasonNumber: n, airDate });
  const today = "2026-12-28";
  check("an episode scheduled: fresh", freshBackdrop({ nextToAir: { season: 3 }, seasons: [season(1, "2010-01-01")] }, today));
  check("a season premiered two months ago: fresh (Edgerunners' season 2)", freshBackdrop({ nextToAir: null, seasons: [season(1, "2022-09-13"), season(2, "2026-10-20")] }, today));
  check("a season dated later: fresh", freshBackdrop({ nextToAir: null, seasons: [season(1, "2027-03-01")] }, today));
  check("last season over six months ago: not fresh", !freshBackdrop({ nextToAir: null, seasons: [season(1, "2019-04-26"), season(2, "2026-06-01")] }, today));
  check("specials don't count", !freshBackdrop({ nextToAir: null, seasons: [season(0, "2026-12-01"), season(1, "2015-01-01")] }, today));
}

// Close-ups: the choice between the default and the candidates.
{
  const m = (similarity: number, closeUp: number) => ({ similarity, closeUp });
  const near = SAME_ART_THRESHOLD + 0.1;
  const far = SAME_ART_THRESHOLD - 0.2;
  const close = CLOSE_UP_THRESHOLD + 0.05;
  check("a wide default unlike the poster stays", chooseBackdrop(m(far, 0.1), [m(far, 0)]) === null);
  check("a one-face close-up default is replaced by a wide candidate", chooseBackdrop(m(far, close), [m(far, 0.1)]) === 0);
  check("...but not by another close-up or a poster look-alike", chooseBackdrop(m(far, close), [m(far, close + 0.1), m(near, 0)]) === null);
  check("Sort Of: like the poster; the first candidate a close-up, the second wide: the second", chooseBackdrop(m(near, 0), [m(far, 0.35), m(far, 0)]) === 1);
  check("like the poster and only close-ups left: the least close-up (the old rule's answer otherwise)", chooseBackdrop(m(near, 0), [m(far, 0.5), m(far, 0.4)]) === 1);
  check("like the poster, nothing unlike it: the default", chooseBackdrop(m(near, 0), [m(near, 0)]) === null);
  // The face finder: no face in a picture of blobs (and the cascade loads).
  const blobs = crop(scene(SW, SH, 3), 0, 150, SW, SW * (9 / 16), 300, 169);
  check("no face in abstract art: close-up 0", closeUpScore(blobs) === 0);
  check("the cascade ships with the show routes", /"\/show\/\*\*\/\*": \["\.\/assets\/face\/facefinder"\]/.test(fs.readFileSync("next.config.ts", "utf8")) && fs.statSync("assets/face/facefinder").size > 200_000);
}

// The pick's maths gives way to other work (async, stepped) and answers
// exactly what the plain call does; the stored answers survive a version
// bump (served while re-measured), failures are never stored, and the
// page that rendered before its pick settles once (BackdropSettle).
{
  const world = scene(SW, SH, 41);
  const poster = withTitle(crop(world, 300, 60, 380, 570, 185, 278));
  const backdrop = crop(world, 0, 150, SW, SW * (9 / 16), 300, 169);
  const other = crop(scene(SW, SH, 42), 0, 150, SW, SW * (9 / 16), 300, 169);
  let ticks = 0;
  const ticker = setInterval(() => ticks++, 0);
  const [a1, a2] = [await artSimilarityAsync(poster, backdrop), await artSimilarityAsync(poster, other)];
  clearInterval(ticker);
  check("async similarity is the plain one, exactly", a1 === artSimilarity(poster, backdrop) && a2 === artSimilarity(poster, other), [a1, a2]);
  check("...and lets timers run while it works", ticks > 0, ticks);
  check("async close-up is the plain one", (await closeUpScoreAsync(other)) === closeUpScore(other));
  // The stepped maths counts its main-thread time and its longest step.
  {
    const before = counterTotals()["backdrop.stepMs"] ?? 0;
    takePeaks();
    await artSimilarityAsync(poster, other);
    const spent = (counterTotals()["backdrop.stepMs"] ?? 0) - before;
    const longest = takePeaks()["backdrop.stepMaxMs"];
    check("the maths's step time is counted (backdrop.stepMs, backdrop.stepMaxMs)", spent > 0 && typeof longest === "number" && longest > 0 && longest <= spent, { spent, longest });
  }
  const pick = fs.readFileSync("src/lib/showBackdrop.ts", "utf8");
  check("an older version's answer is served while re-measured (not the default)", /if \(kept\) \{\s*count\("backdrop\.staleServed"\);\s*return settled\(kept\.path \?\? backdropPath\);/.test(pick));
  check("answers stored under the old versioned keys are still read", /LEGACY_VERSIONS = \["v5", "v4", "v3", "v2"\]/.test(pick) && /picks\(\)\.get\(`\$\{v\}:\$\{key\}`\)/.test(pick));
  check("a failure is never stored", /if \(pick\) \{\s*count\("backdrop\.measured"\);\s*picks\(\)\.set\(key/.test(pick));
  check("the maths runs stepped in the pick", /artSimilarityAsync\(poster, img\)/.test(pick) && /closeUpScoreAsync\(img\)/.test(pick) && !/[^A-Za-z]artSimilarity\(poster/.test(pick));
  const showPage = fs.readFileSync("src/app/show/[tmdbId]/page.tsx", "utf8");
  const seasonPage = fs.readFileSync("src/app/show/[tmdbId]/season/[season]/page.tsx", "utf8");
  check("a page drawn before its pick settles once", /!heroBackdrop\.settled && <BackdropSettle/.test(showPage) && /!heroBackdrop\.settled && \(\s*<BackdropSettle/.test(seasonPage));
}

console.log(failures === 0 ? "\nall backdrop-pick checks passed" : `\n${failures} backdrop-pick check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
