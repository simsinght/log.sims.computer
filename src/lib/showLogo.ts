/**
 * The show page's title art: the show's TMDB title logo, when there is one
 * that reads on tvlog's near-black page (src/app/show/[tmdbId]/page.tsx,
 * SHOW_TITLE_LOGO).
 *
 * Many logos are drawn for light backgrounds (black lettering) and vanish
 * on #0a0a0a. So each candidate's tone is measured once: TMDB's w185 copy of
 * the PNG (a few KB, from TMDB's image CDN, not the API) is decoded with
 * sharp and its opaque pixels are averaged.
 *   light   at least 40% of its opaque pixels have 3:1 contrast with the
 *           page: shown as drawn.
 *   dark + monochrome (black or grey lettering, little colour): used only
 *           when no candidate is light, drawn white (CSS brightness(0)
 *           invert(1)), which keeps its shape.
 *   dark + coloured: never used. Nothing usable: the text title.
 * Tones are kept in memory by file path (bounded) and on disk
 * (<TVLOG_DATA_DIR>/logo-tones.json, written soon and coalesced by
 * ../durableStore.ts; a TMDB file path is content-addressed, so a tone never
 * changes), so the work is once per logo, not once per logo per deploy;
 * nothing runs on a timer or per page view. A show's first view ever waits
 * at most PICK_BUDGET_MS for it and otherwise shows the text title while
 * the measuring finishes.
 */
import "server-only";
import sharp from "sharp";
import { getShowDetailShared, getShowImages, tmdbImageUrl } from "@/lib/tmdb";
import { errName } from "@/lib/errors";
import { openKeyValueMap, type KeyValueMap } from "@/lib/durableStore";
import { singleton } from "@/lib/singleton";

export interface ShowLogo {
  url: string;
  aspectRatio: number;
  // Dark monochrome art, drawn white.
  invert: boolean;
}

type Tone = "light" | "dark-mono" | "dark-colour" | "unknown";

// Candidates measured per show, best first.
const MAX_CANDIDATES = 4;
// How long a page waits for the pick before rendering the text title.
const PICK_BUDGET_MS = 1500;
const FETCH_TIMEOUT_MS = 4000;
const TONE_CACHE_MAX = 5000;
// Stored tones (~60 bytes each): past this many, new ones stay in memory only.
const TONE_STORE_MAX = 20_000;

const tones = new Map<string, Promise<Tone>>();
type KnownTone = Exclude<Tone, "unknown">;
const storedTones = (): KeyValueMap<KnownTone> => singleton("__tvlogLogoTones", () => openKeyValueMap<KnownTone>("logo-tones"));
const isKnownTone = (v: unknown): v is KnownTone => v === "light" || v === "dark-mono" || v === "dark-colour";

// Linear-light luminance (WCAG) from an sRGB channel 0–255.
function linear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}
// A pixel reads on the page when its contrast with #0a0a0a is at least 3:1
// (WCAG's large-text level): relative luminance ≥ 0.11.
const READABLE_LUMINANCE = 0.11;
// Light enough: at least this share of the opaque pixels read.
const READABLE_SHARE = 0.4;
// Monochrome: mean chroma (max − min channel, 0–1) under this.
const MONO_CHROMA = 0.1;

/**
 * Pure: a tone from RGBA pixels (exported for scripts/show-logo-check.ts).
 * Only opaque pixels (alpha ≥ 128) count. Red on black (Mr. Robot) reads;
 * black, navy or dark red lettering doesn't.
 */
export function toneOfPixels(rgba: Uint8Array | Buffer): Tone {
  let n = 0;
  let readable = 0;
  let chroma = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3] < 128) continue;
    const l = 0.2126 * linear(rgba[i]) + 0.7152 * linear(rgba[i + 1]) + 0.0722 * linear(rgba[i + 2]);
    n++;
    if (l >= READABLE_LUMINANCE) readable++;
    chroma += (Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - Math.min(rgba[i], rgba[i + 1], rgba[i + 2])) / 255;
  }
  if (n === 0) return "unknown";
  if (readable / n >= READABLE_SHARE) return "light";
  return chroma / n < MONO_CHROMA ? "dark-mono" : "dark-colour";
}

async function measure(filePath: string): Promise<Tone> {
  const url = tmdbImageUrl(filePath, "w185");
  if (!url) return "unknown";
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return "unknown";
    const { data } = await sharp(Buffer.from(await res.arrayBuffer()))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return toneOfPixels(data);
  } catch (err) {
    console.error("[show-logo] tone failed", { error: errName(err) });
    return "unknown";
  }
}

function toneOf(filePath: string): Promise<Tone> {
  let t = tones.get(filePath);
  if (!t) {
    if (tones.size >= TONE_CACHE_MAX) tones.delete(tones.keys().next().value as string);
    let saved: unknown;
    try {
      saved = storedTones().get(filePath);
    } catch {
      saved = undefined;
    }
    if (isKnownTone(saved)) {
      t = Promise.resolve(saved);
      tones.set(filePath, t);
      return t;
    }
    t = measure(filePath);
    tones.set(filePath, t);
    void t.then((v) => {
      // A failure isn't kept: the next view measures again.
      if (v === "unknown") tones.delete(filePath);
      else {
        try {
          const store = storedTones();
          if ((store.size ?? 0) < TONE_STORE_MAX) store.set(filePath, v);
        } catch {
          // memory only
        }
      }
    });
  }
  return t;
}

function logoOf(c: { filePath: string; aspectRatio: number }, invert: boolean): ShowLogo | null {
  const url = tmdbImageUrl(c.filePath, "w500");
  return url ? { url, aspectRatio: c.aspectRatio, invert } : null;
}

async function pick(show: { tmdbId: number; originalLanguage: string | null }): Promise<ShowLogo | null> {
  const candidates = (await getShowImages(show)).logos.slice(0, MAX_CANDIDATES);
  // The best candidate drawn to read on a dark page; else the best dark
  // monochrome one, drawn white.
  let mono: (typeof candidates)[number] | null = null;
  for (const c of candidates) {
    const tone = await toneOf(c.filePath);
    if (tone === "light") return logoOf(c, false);
    if (tone === "dark-mono" && !mono) mono = c;
  }
  return mono ? logoOf(mono, true) : null;
}

/** The show's title logo, or null (none, none readable, or not ready in time). Never throws. */
export async function pickShowLogo(show: { tmdbId: number; originalLanguage: string | null }): Promise<ShowLogo | null> {
  const picked = pick(show).catch((err) => {
    console.error("[show-logo] pick failed; text title", { tmdbId: show.tmdbId, error: errName(err) });
    return null;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PICK_BUDGET_MS);
  });
  try {
    return await Promise.race([picked, late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface TextlessPoster {
  url: string;
  // TMDB's w780 copy, for the poster lightbox.
  largeUrl: string;
}

/**
 * The show's best language-less poster (usually textless: the art without
 * the title), from the same cached images entry as the logo; null when it
 * has none. Never throws.
 */
export async function pickTextlessPoster(show: { tmdbId: number; originalLanguage: string | null }): Promise<TextlessPoster | null> {
  try {
    const path = (await getShowImages(show)).textlessPosters[0];
    const url = tmdbImageUrl(path, "w500");
    const largeUrl = tmdbImageUrl(path, "w780");
    return url && largeUrl ? { url, largeUrl } : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Home's Next up tiles: the logo without ever waiting for it.

// Most background logo picks running at once (each: the cached images
// entry, then up to MAX_CANDIDATES small PNG fetches + sharp decodes, those
// tones kept by `tones` above).
const HOME_LOGO_JOBS = 2;
// Most waiting; more are simply asked for again on a later view.
const HOME_LOGO_QUEUE = 24;
const HOME_LOGO_MAX = 2000;
// A show with no usable logo is asked again after this long (a new one may
// have been added on TMDB, or a fetch failed).
const HOME_LOGO_NONE_MS = 6 * 60 * 60 * 1000;

const homeLogos = new Map<number, { logo: ShowLogo | null; at: number }>();
const homeQueue: number[] = [];
const homeQueued = new Set<number>();
let homeRunning = 0;

function pumpHomeLogos(): void {
  while (homeRunning < HOME_LOGO_JOBS && homeQueue.length > 0) {
    const tmdbId = homeQueue.shift() as number;
    homeRunning++;
    void (async () => {
      try {
        const detail = await getShowDetailShared(tmdbId);
        const logo = await pick({ tmdbId, originalLanguage: detail.originalLanguage });
        if (homeLogos.size >= HOME_LOGO_MAX) homeLogos.delete(homeLogos.keys().next().value as number);
        homeLogos.set(tmdbId, { logo, at: Date.now() });
      } catch (err) {
        console.error("[show-logo] home pick failed", { tmdbId, error: errName(err) });
      } finally {
        homeRunning--;
        homeQueued.delete(tmdbId);
        pumpHomeLogos();
      }
    })();
  }
}

/**
 * The show's title logo for a home tile, only if it is already known in
 * this process: a Map lookup, never a wait. Unknown: null now, and a pick is
 * queued in the background (at most HOME_LOGO_JOBS at once, HOME_LOGO_QUEUE
 * waiting), so a later view has it. The tile shows the text title until
 * then. Never throws.
 */
export function peekShowLogo(tmdbId: number): ShowLogo | null {
  const known = homeLogos.get(tmdbId);
  if (known && (known.logo || Date.now() - known.at < HOME_LOGO_NONE_MS)) return known.logo;
  if (!homeQueued.has(tmdbId) && homeQueue.length < HOME_LOGO_QUEUE) {
    homeQueued.add(tmdbId);
    homeQueue.push(tmdbId);
    pumpHomeLogos();
  }
  return known?.logo ?? null;
}
