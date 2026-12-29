/**
 * The show page's backdrop: TMDB's default, unless it is the poster's key
 * art again (the same people looking out twice, one above the other) or a
 * one-face close-up (src/lib/faceCloseUp.ts: the poster already shows the
 * face; a backdrop should be wider), in which case another of the show's
 * backdrops that is neither (src/lib/artSimilarity.ts: the measures, the
 * bars and chooseBackdrop).
 *
 * Once per show (per poster and default backdrop pair): TMDB's small copies
 * are decoded with sharp (w185 poster, w300 backdrops, 5-20 KB each, from
 * TMDB's image CDN, not the API); a backdrop costs about 0.1s of CPU for the
 * likeness and a few ms for the face finder. The default is measured first;
 * only when it matches or is a close-up is the show's images list read (the cached `tv-images`
 * request the logo uses, so no new kind of API call) and up to
 * MAX_ALTERNATIVES candidates measured, best first, until one is neither.
 * None qualifies: chooseBackdrop's fallback, or the default. Nor is anything measured while a season
 * airs or premiered lately (freshBackdrop): TMDB's images carry no date or
 * season, and the default is then the new season's art. The answer is kept durably
 * (`<TVLOG_DATA_DIR>/show-backdrops.json`; in memory without a data dir),
 * so nothing is measured per page view or on a timer. A page doesn't wait
 * for a show's first answer (PICK_BUDGET_MS 0): it shows the default and
 * settles in place when the pick is ready (BackdropSettle). Measurements run
 * one at a time process-wide (src/lib/pickQueue.ts, a bounded queue); a
 * failure backs off RETRY_AFTER_MS.
 */
import "server-only";
import sharp from "sharp";
import { getShowImages, tmdbImageUrl } from "@/lib/tmdb";
import { errName } from "@/lib/errors";
import { openKeyValueMap, type KeyValueMap } from "@/lib/durableStore";
import { count, counterTotals } from "@/lib/metrics/counters";
import {
  artSimilarityAsync,
  chooseBackdrop,
  CLOSE_UP_THRESHOLD,
  freshBackdrop,
  rankBackdropCandidates,
  SAME_ART_THRESHOLD,
  type MeasuredBackdrop,
  type Pixels,
} from "@/lib/artSimilarity";
import { closeUpScoreAsync } from "@/lib/faceCloseUp";
import { todayIso } from "@/lib/showPages";
import { pickQueueHealth, runPicker } from "@/lib/pickQueue";
import { singleton } from "@/lib/singleton";

// A page doesn't wait for a show never measured: it shows TMDB's default
// and settles in place when the pick is ready (BackdropSettle). Waiting
// here held every first view up to a second on the NAS for optional work.
const PICK_BUDGET_MS = 0;
// After a failed measurement (an image or the images list that didn't
// load), a show isn't measured again for this long; nothing is stored.
const RETRY_AFTER_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 4000;
const MAX_ALTERNATIVES = 4;
// Stamped on every stored answer: bump it when the measure, the threshold
// or the candidate rules change. An answer from an older version is still
// served (the pick that was working) while it is measured again in the
// background, and replaced when that is done; it is never thrown away for a
// default.
const PICK_VERSION = "v6";
// Before v6 the version was part of the key ("v5:<id>:..."): answers stored
// that way are read too, so a deploy doesn't lose them.
const LEGACY_VERSIONS = ["v5", "v4", "v3", "v2"];

/** The pick: the backdrop path to show instead of the default, or null (the default); `v`, the version that measured it. */
type Pick = { path: string | null; score: number; closeUp?: number; v?: string };

// One per process (singleton): a second copy of this module (another route
// bundle) must not hold its own copy of the file, or a page would not see an
// answer /api/backdrop just saved and the two copies would overwrite each
// other's answers on disk.
const picks = (): KeyValueMap<Pick> => singleton("__tvlogShowBackdrops", () => openKeyValueMap<Pick>("show-backdrops"));
const inFlight = singleton("__tvlogShowBackdropsInFlight", () => new Map<string, Promise<Pick | null>>());
const failedUntil = singleton("__tvlogShowBackdropsFailed", () => new Map<string, number>());

/** The stored answer for a key: this version's or an older one (v absent: from a legacy key). */
function storedPick(key: string): Pick | undefined {
  const kept = picks().get(key);
  if (kept) return kept;
  for (const v of LEGACY_VERSIONS) {
    const old = picks().get(`${v}:${key}`);
    if (old) return { ...old, v };
  }
  return undefined;
}

/**
 * Counts only, for /api/healthz: answers stored, and since the process
 * started how many were measured, failed, missed a first view's wait, and
 * how often an older version's answer was served while re-measuring; the
 * queue's jobs run, their main-thread maths time (ms, summed over steps) and
 * wall time (ms) since the start.
 */
export function backdropPickHealth(): {
  saved: number | null;
  measured: number;
  failed: number;
  late: number;
  staleServed: number;
  skipped: number;
  backoff: number;
  jobs: number;
  stepMs: number;
  jobMs: number;
  queue: ReturnType<typeof pickQueueHealth>;
} {
  const size = (picks() as { size?: number }).size;
  const t = counterTotals();
  return {
    saved: typeof size === "number" ? size : null,
    measured: t["backdrop.measured"] ?? 0,
    failed: t["backdrop.failed"] ?? 0,
    late: t["backdrop.late"] ?? 0,
    staleServed: t["backdrop.staleServed"] ?? 0,
    skipped: t["backdrop.skipped"] ?? 0,
    backoff: t["backdrop.backoff"] ?? 0,
    jobs: t["backdrop.jobs"] ?? 0,
    stepMs: Math.round(t["backdrop.stepMs"] ?? 0),
    jobMs: Math.round(t["backdrop.jobMs"] ?? 0),
    queue: pickQueueHealth(),
  };
}

async function pixels(path: string, size: string): Promise<Pixels | null> {
  const url = tmdbImageUrl(path, size);
  if (!url) return null;
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) return null;
  const { data, info } = await sharp(Buffer.from(await res.arrayBuffer()))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, channels: info.channels };
}

/** Measures; null when something failed (not kept: the next view tries again). */
async function measure(show: Show): Promise<Pick | null> {
  try {
    const [poster, backdrop] = await Promise.all([
      pixels(show.posterPath, "w185"),
      pixels(show.backdropPath, "w300"),
    ]);
    if (!poster || !backdrop) return null;
    // The maths gives way to other requests between steps (a slow CPU takes
    // seconds per picture; the server keeps answering meanwhile).
    const measured = async (img: Pixels): Promise<MeasuredBackdrop> => ({
      similarity: await artSimilarityAsync(poster, img),
      closeUp: await closeUpScoreAsync(img),
    });
    const def = await measured(backdrop);
    const score = def.similarity;
    if (def.similarity < SAME_ART_THRESHOLD && def.closeUp < CLOSE_UP_THRESHOLD) {
      return { path: null, score, closeUp: def.closeUp };
    }

    // Measured best first; stop at the first that is neither like the
    // poster nor a close-up (chooseBackdrop takes the first such).
    const candidates = rankBackdropCandidates((await getShowImages(show)).backdrops, show.backdropPath).slice(0, MAX_ALTERNATIVES);
    const seen: { path: string; m: MeasuredBackdrop }[] = [];
    for (const c of candidates) {
      const alt = await pixels(c.filePath, "w300");
      if (!alt) continue;
      const m = await measured(alt);
      seen.push({ path: c.filePath, m });
      if (m.similarity < SAME_ART_THRESHOLD && m.closeUp < CLOSE_UP_THRESHOLD) break;
    }
    const i = chooseBackdrop(def, seen.map((x) => x.m));
    return { path: i === null ? null : seen[i].path, score, closeUp: def.closeUp };
  } catch (err) {
    count("backdrop.failed");
    console.error("[show-backdrop] measure failed; default backdrop", { tmdbId: show.tmdbId, error: errName(err) });
    return null;
  }
}

type Show = { tmdbId: number; originalLanguage: string | null; posterPath: string; backdropPath: string };

/**
 * The backdrop path the show page should use: TMDB's default
 * (`show.backdropPath`) unless it repeats the poster's art or is a one-face
 * close-up and a better one exists. Never throws; waits at most `waitMs`
 * (PICK_BUDGET_MS for a page). `settled` false: the answer wasn't ready, so
 * `path` is the default for now (the measuring carries on; BackdropSettle
 * asks again once and refreshes the page if the pick differs).
 */
export async function pickShowBackdropState(
  show: {
    tmdbId: number;
    originalLanguage: string | null;
    posterPath: string | null;
    backdropPath: string | null;
    nextToAir: unknown;
    seasons: { seasonNumber: number; airDate: string | null }[];
  },
  { fresh = true, waitMs = PICK_BUDGET_MS }: { fresh?: boolean; waitMs?: number } = {},
): Promise<{ path: string | null; settled: boolean }> {
  const { posterPath, backdropPath } = show;
  const settled = (path: string | null) => ({ path, settled: true });
  if (!posterPath || !backdropPath) return settled(backdropPath);
  // A season airing now or lately: the default is its key art; keep it.
  if (fresh && freshBackdrop(show, todayIso())) return settled(backdropPath);
  const key = `${show.tmdbId}:${posterPath}:${backdropPath}`;
  const kept = storedPick(key);
  if (kept && kept.v === PICK_VERSION) return settled(kept.path ?? backdropPath);
  // A recent failure: the old answer or the default, no new attempt yet.
  if ((failedUntil.get(key) ?? 0) > Date.now()) {
    count("backdrop.backoff");
    return settled(kept?.path ?? backdropPath);
  }
  let job = inFlight.get(key);
  if (!job) {
    job = runPicker(() => measure({ ...show, posterPath, backdropPath })).then((pick) => {
      // Not queued (too many waiting): nothing stored, no backoff.
      if (pick === "skipped") return null;
      // A failure (null) is never stored; it backs off RETRY_AFTER_MS.
      if (pick) {
        count("backdrop.measured");
        picks().set(key, { ...pick, v: PICK_VERSION });
        failedUntil.delete(key);
      } else {
        if (failedUntil.size > 1000) failedUntil.clear();
        failedUntil.set(key, Date.now() + RETRY_AFTER_MS);
      }
      return pick;
    });
    inFlight.set(key, job);
    void job.finally(() => inFlight.delete(key));
  }
  // An older version's answer: served now, replaced when the new one is in
  // (a later view shows it; the old pick is kept rather than the default).
  if (kept) {
    count("backdrop.staleServed");
    return settled(kept.path ?? backdropPath);
  }
  if (waitMs <= 0) {
    count("backdrop.late");
    return { path: backdropPath, settled: false };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), waitMs);
  });
  try {
    const pick = await Promise.race([job, late]);
    if (pick === "late") {
      count("backdrop.late");
      return { path: backdropPath, settled: false };
    }
    // A failure: the default, and not settled (a later view measures again).
    return pick ? settled(pick.path ?? backdropPath) : { path: backdropPath, settled: false };
  } finally {
    clearTimeout(timer);
  }
}

/** pickShowBackdropState's path alone. */
export async function pickShowBackdrop(
  show: Parameters<typeof pickShowBackdropState>[0],
  opts: Parameters<typeof pickShowBackdropState>[1] = {},
): Promise<string | null> {
  return (await pickShowBackdropState(show, opts)).path;
}
