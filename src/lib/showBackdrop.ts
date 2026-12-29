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
 * so nothing is measured per page view or on a timer. A page waits at most
 * PICK_BUDGET_MS for a show's first answer, then shows the default while
 * the measuring finishes for the next view.
 */
import "server-only";
import sharp from "sharp";
import { getShowImages, tmdbImageUrl } from "@/lib/tmdb";
import { errName } from "@/lib/errors";
import { openKeyValueMap, type KeyValueMap } from "@/lib/durableStore";
import {
  artSimilarity,
  chooseBackdrop,
  CLOSE_UP_THRESHOLD,
  freshBackdrop,
  rankBackdropCandidates,
  SAME_ART_THRESHOLD,
  type MeasuredBackdrop,
  type Pixels,
} from "@/lib/artSimilarity";
import { closeUpScore } from "@/lib/faceCloseUp";
import { todayIso } from "@/lib/showPages";

const PICK_BUDGET_MS = 1000;
const FETCH_TIMEOUT_MS = 4000;
const MAX_ALTERNATIVES = 4;
// Part of every stored answer's key: bump it when the measure, the
// threshold or the candidate rules change, so old answers are measured again.
const PICK_VERSION = "v5";

/** The pick: the backdrop path to show instead of the default, or null (the default). */
type Pick = { path: string | null; score: number; closeUp?: number };

let store: KeyValueMap<Pick> | null = null;
const picks = () => (store ??= openKeyValueMap<Pick>("show-backdrops"));
const inFlight = new Map<string, Promise<Pick | null>>();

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
    const measured = (img: Pixels): MeasuredBackdrop => ({ similarity: artSimilarity(poster, img), closeUp: closeUpScore(img) });
    const def = measured(backdrop);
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
      const m = measured(alt);
      seen.push({ path: c.filePath, m });
      if (m.similarity < SAME_ART_THRESHOLD && m.closeUp < CLOSE_UP_THRESHOLD) break;
    }
    const i = chooseBackdrop(def, seen.map((x) => x.m));
    return { path: i === null ? null : seen[i].path, score, closeUp: def.closeUp };
  } catch (err) {
    console.error("[show-backdrop] measure failed; default backdrop", { tmdbId: show.tmdbId, error: errName(err) });
    return null;
  }
}

type Show = { tmdbId: number; originalLanguage: string | null; posterPath: string; backdropPath: string };

/**
 * The backdrop path the show page should use: TMDB's default
 * (`show.backdropPath`) unless it repeats the poster's art and a better one
 * exists. Never throws; waits at most PICK_BUDGET_MS.
 */
export async function pickShowBackdrop(
  show: {
    tmdbId: number;
    originalLanguage: string | null;
    posterPath: string | null;
    backdropPath: string | null;
    nextToAir: unknown;
    seasons: { seasonNumber: number; airDate: string | null }[];
  },
  { fresh = true }: { fresh?: boolean } = {},
): Promise<string | null> {
  const { posterPath, backdropPath } = show;
  if (!posterPath || !backdropPath) return backdropPath;
  // A season airing now or lately: the default is its key art; keep it.
  if (fresh && freshBackdrop(show, todayIso())) return backdropPath;
  const key = `${PICK_VERSION}:${show.tmdbId}:${posterPath}:${backdropPath}`;
  const kept = picks().get(key);
  if (kept) return kept.path ?? backdropPath;
  let job = inFlight.get(key);
  if (!job) {
    job = measure({ ...show, posterPath, backdropPath }).then((pick) => {
      if (pick) picks().set(key, pick);
      return pick;
    });
    inFlight.set(key, job);
    void job.finally(() => inFlight.delete(key));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PICK_BUDGET_MS);
  });
  try {
    const pick = await Promise.race([job, late]);
    return pick?.path ?? backdropPath;
  } finally {
    clearTimeout(timer);
  }
}
