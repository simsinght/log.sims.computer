/**
 * A season page's own backdrop: key art made for that season, found by
 * when it was uploaded. TMDB has no backdrops per season and its image
 * lists carry no dates, but the show's change log does (`/tv/<id>/changes`,
 * getShowBackdropAdditions): a backdrop added to the show around a season's
 * release (from 60 days before its first episode to 30 days after its last)
 * is, most of the time, that season's promotional art (Atlanta's blue faces
 * for Robbin' Season, the orange heads for season 4).
 *
 * Of the show's backdrops added in that window: 16:9 and at least 1920
 * wide, textless first, then the best voted; up to MAX_TRIED measured; the
 * first that isn't the season poster's own art, isn't a one-face close-up
 * (the show pick's tests, src/lib/artSimilarity.ts) and isn't mostly
 * black where the hero shows it (darkShare) is the season's backdrop; once
 * a candidate has been passed over as a repeat of the season poster, later
 * ones must be supported key art (supportedAfterRepeat), so the pick never
 * digs down to a lesser image. That is the
 * season's backdrop. None (an older season from before backdrops were
 * uploaded with dates, nothing that passes): null, and the page keeps
 * today's choice (src/lib/showBackdrop.ts).
 *
 * Cost, once per season (and again only when a new episode airs): one
 * change-log request per 14 days of the window (a 10-episode weekly season
 * about 10, a season dropped in one day about 7) plus TMDB's small copies
 * of up to MAX_TRIED backdrops and the season poster, measured with the
 * show pick's stepped maths (it gives way to other requests). Stored in
 * `<TVLOG_DATA_DIR>/season-backdrops.json`; the page waits at most
 * PICK_BUDGET_MS and settles in place afterwards (BackdropSettle). One
 * season is measured at a time (MAX_CONCURRENT; a second view of the same
 * season joins the one under way); a failure is never stored and the season
 * isn't tried again for RETRY_AFTER_MS.
 */
import "server-only";
import sharp from "sharp";
import { getShowBackdropAdditions, getShowImages, tmdbImageUrl } from "@/lib/tmdb";
import { errName } from "@/lib/errors";
import { openKeyValueMap, type KeyValueMap } from "@/lib/durableStore";
import { count } from "@/lib/metrics/counters";
import { artSimilarityAsync, CLOSE_UP_THRESHOLD, SAME_ART_THRESHOLD, type Pixels } from "@/lib/artSimilarity";
import { closeUpScoreAsync } from "@/lib/faceCloseUp";
import { todayIso } from "@/lib/showPages";
import { changeLogSpans, seasonWindow, supportedAfterRepeat } from "@/lib/seasonWindow";

const PICK_BUDGET_MS = 1000;
const FETCH_TIMEOUT_MS = 4000;
const MAX_TRIED = 4;
const MIN_WIDTH = 1920;
const VERSION = "s1";
// The hero shows about the middle 65% of the width; a picture whose middle
// is mostly near-black (a small image floating on black) is passed over.
const MAX_DARK = 0.6;

/** The share of the middle 65% of the picture that is near-black (luminance under 28 of 255). */
export function darkShare(img: Pixels): number {
  const { width, height, channels, data } = img;
  const x0 = Math.round(width * 0.175);
  const x1 = Math.round(width * 0.825);
  let dark = 0;
  let n = 0;
  for (let y = 0; y < height; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * width + x) * channels;
      if (0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2] < 28) dark++;
      n++;
    }
  }
  return n ? dark / n : 0;
}

// Seasons measured at once (others wait their turn): the work is
// background, and a slow CPU shouldn't run several at a time.
const MAX_CONCURRENT = 1;
// After a failure (TMDB error, 429, an image that didn't load), a season is
// not tried again for this long; nothing is stored, so a later view retries.
const RETRY_AFTER_MS = 10 * 60_000;

type Answer = { path: string | null; v: string };
let store: KeyValueMap<Answer> | null = null;
const answers = () => (store ??= openKeyValueMap<Answer>("season-backdrops"));
const inFlight = new Map<string, Promise<Answer | null>>();
const failedUntil = new Map<string, number>();

let running = 0;
const waiting: (() => void)[] = [];
/** Runs `job` when fewer than MAX_CONCURRENT are running, in arrival order. */
async function limited<T>(job: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await job();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

async function pixels(path: string, size: string): Promise<Pixels | null> {
  const url = tmdbImageUrl(path, size);
  if (!url) return null;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) return null;
  const { data, info } = await sharp(Buffer.from(await res.arrayBuffer())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

type ShowIn = { tmdbId: number; originalLanguage: string | null; posterPath: string | null };

async function measure(show: ShowIn, posterPath: string, window: { start: string; end: string }): Promise<Answer | null> {
  try {
    const added = new Map<string, string>();
    // One span at a time: a handful of small requests, never a burst.
    for (const [a, b] of changeLogSpans(window)) {
      for (const [file, day] of await getShowBackdropAdditions(show.tmdbId, a, b)) if (!added.has(file)) added.set(file, day);
    }
    const candidates = (await getShowImages(show)).backdrops
      .filter((c) => added.has(c.filePath) && c.width >= MIN_WIDTH && Math.abs(c.aspectRatio - 16 / 9) < 0.03)
      .sort((x, y) => Number(x.language !== null) - Number(y.language !== null) || y.voteAverage - x.voteAverage || y.voteCount - x.voteCount)
      .slice(0, MAX_TRIED);
    if (candidates.length === 0) return { path: null, v: VERSION };
    const poster = await pixels(posterPath, "w185");
    if (!poster) return null;
    let passedRepeat = false;
    for (const c of candidates) {
      // Past a poster repeat, only supported key art (supportedAfterRepeat).
      if (passedRepeat && !supportedAfterRepeat(c)) continue;
      const img = await pixels(c.filePath, "w300");
      if (!img) continue;
      if ((await artSimilarityAsync(poster, img)) >= SAME_ART_THRESHOLD) {
        passedRepeat = true;
        continue;
      }
      if ((await closeUpScoreAsync(img)) >= CLOSE_UP_THRESHOLD) continue;
      if (darkShare(img) >= MAX_DARK) continue;
      return { path: c.filePath, v: VERSION };
    }
    return { path: null, v: VERSION };
  } catch (err) {
    count("backdrop.failed");
    console.error("[season-backdrop] measure failed; the show's backdrop", { tmdbId: show.tmdbId, error: errName(err) });
    return null;
  }
}

/**
 * The season's own backdrop path, or null (none: the page keeps today's
 * choice). `settled` false: not ready within `waitMs` (the measuring
 * carries on; BackdropSettle asks again once).
 */
export async function pickSeasonArtState(
  show: ShowIn,
  season: { seasonNumber: number; posterPath: string | null },
  airDates: (string | null)[],
  { waitMs = PICK_BUDGET_MS }: { waitMs?: number } = {},
): Promise<{ path: string | null; settled: boolean }> {
  const posterPath = season.posterPath ?? show.posterPath;
  const window = season.seasonNumber >= 1 && posterPath ? seasonWindow(airDates, todayIso()) : null;
  if (!window || !posterPath) return { path: null, settled: true };
  // The window's end in the key: a new episode airing widens it, and the season is looked at again.
  const key = `${show.tmdbId}:${season.seasonNumber}:${posterPath}:${window.start}:${window.end}`;
  const kept = answers().get(key);
  if (kept && kept.v === VERSION) return { path: kept.path, settled: true };
  // A recent failure: today's choice, no new attempt until RETRY_AFTER_MS.
  if ((failedUntil.get(key) ?? 0) > Date.now()) return { path: null, settled: true };
  let job = inFlight.get(key);
  if (!job) {
    job = limited(() => measure(show, posterPath, window)).then((a) => {
      if (a) {
        count("backdrop.measured");
        answers().set(key, a);
        failedUntil.delete(key);
      } else {
        if (failedUntil.size > 1000) failedUntil.clear();
        failedUntil.set(key, Date.now() + RETRY_AFTER_MS);
      }
      return a;
    });
    inFlight.set(key, job);
    void job.finally(() => inFlight.delete(key));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), waitMs);
  });
  try {
    const a = await Promise.race([job, late]);
    if (a === "late") {
      count("backdrop.late");
      return { path: null, settled: false };
    }
    return a ? { path: a.path, settled: true } : { path: null, settled: false };
  } finally {
    clearTimeout(timer);
  }
}
