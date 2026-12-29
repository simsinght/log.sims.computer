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
  // Where the art is inside the image (fractions of its width and height,
  // transparent padding trimmed), when measured: home tiles size and crop
  // by it, so a padded logo isn't drawn small. Absent: the whole image.
  box?: LogoBox;
}

/** A logo's content box inside its image, as fractions (0-1) of the width and height. */
export interface LogoBox {
  x: number;
  y: number;
  w: number;
  h: number;
  // How heavy the art looks on a dark tile, 0-1 (visualWeight): a solid
  // light shape (Peep Show's eye) ~0.5, a wordmark or outline ~0.1-0.3.
  // Absent on picks stored before it; 0 when unknown (no reduction).
  weight?: number;
}

/** What one pass over a logo's pixels measures: its box, plus its ink. */
export interface LogoPixels extends LogoBox {
  // Share of the box's pixels that are visible (alpha at least 24).
  ink: number;
  // Mean light over the box: each visible pixel's luminance times its
  // alpha, /255, transparent ones 0.
  light: number;
}

/**
 * The weight a logo is sized by: how much light it puts on the tile. Its
 * own light, or for dark monochrome art drawn white (invert) its ink.
 */
export function visualWeight(px: LogoPixels, invert: boolean): number {
  return Math.round((invert ? px.ink : px.light) * 1000) / 1000;
}

/**
 * Pure: the box around a logo's visible pixels (alpha at least 24 of 255)
 * in an RGBA image `width` wide, as fractions rounded to 3 decimals; null
 * when nothing is visible. One pass over the pixels (a w185 copy: about
 * 13k pixels, a fraction of a millisecond).
 */
export function contentBox(rgba: Uint8Array | Buffer, width: number, height: number): LogoPixels | null {
  let minX = width, minY = height, maxX = -1, maxY = -1, ink = 0, light = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      const i = row + x * 4;
      const a = rgba[i + 3];
      if (a < 24) continue;
      ink++;
      light += (0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2]) * a;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const area = (maxX - minX + 1) * (maxY - minY + 1);
  return {
    x: r(minX / width),
    y: r(minY / height),
    w: r((maxX - minX + 1) / width),
    h: r((maxY - minY + 1) / height),
    ink: r(ink / area),
    light: r(light / (255 * 255 * area)),
  };
}

// Content boxes measured alongside the tones in this process (by file path), so
// a home pick right after a tone measurement needs no second decode.
const BOXES_MAX = 2000;
const boxes = new Map<string, LogoPixels | null>();
function rememberBox(filePath: string, box: LogoPixels | null): void {
  if (boxes.size >= BOXES_MAX) boxes.delete(boxes.keys().next().value as string);
  boxes.set(filePath, box);
}

/** A logo's content box: from this process's tone measurement, else one small fetch and decode. Never throws. */
async function boxOf(filePath: string): Promise<LogoPixels | null> {
  if (boxes.has(filePath)) return boxes.get(filePath) ?? null;
  const url = tmdbImageUrl(filePath, "w185");
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return null;
    const { data, info } = await sharp(Buffer.from(await res.arrayBuffer()))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const box = contentBox(data, info.width, info.height);
    rememberBox(filePath, box);
    return box;
  } catch {
    return null;
  }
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
    const { data, info } = await sharp(Buffer.from(await res.arrayBuffer()))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    // The same decode gives the content box (home tiles: boxOf).
    rememberBox(filePath, contentBox(data, info.width, info.height));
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

/** The chosen candidate (its file path, aspect ratio, whether drawn white), or null. */
async function pickCandidate(show: {
  tmdbId: number;
  originalLanguage: string | null;
}): Promise<{ filePath: string; aspectRatio: number; invert: boolean } | null> {
  const candidates = (await getShowImages(show)).logos.slice(0, MAX_CANDIDATES);
  // The best candidate drawn to read on a dark page; else the best dark
  // monochrome one, drawn white.
  let mono: (typeof candidates)[number] | null = null;
  for (const c of candidates) {
    const tone = await toneOf(c.filePath);
    if (tone === "light") return { filePath: c.filePath, aspectRatio: c.aspectRatio, invert: false };
    if (tone === "dark-mono" && !mono) mono = c;
  }
  return mono ? { filePath: mono.filePath, aspectRatio: mono.aspectRatio, invert: true } : null;
}

async function pick(show: { tmdbId: number; originalLanguage: string | null }): Promise<ShowLogo | null> {
  const c = await pickCandidate(show);
  return c ? logoOf(c, c.invert) : null;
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
// Shows kept (~200 bytes each in the file).
const HOME_LOGO_MAX = 5000;
// A show with no usable logo is asked again after this long (a new one may
// have been added on TMDB, or a fetch failed).
const HOME_LOGO_NONE_MS = 6 * 60 * 60 * 1000;

interface HomeLogo {
  logo: ShowLogo | null;
  // When it was picked (ms): a "no logo" answer is asked again after HOME_LOGO_NONE_MS.
  at: number;
}
// On disk, compact (~60 bytes): TMDB's file path, the aspect ratio, 1 when
// drawn white, the time; no `p` = no usable logo.
interface StoredHomeLogo {
  p?: string;
  r?: number;
  i?: 1;
  // The content box (LogoBox) as [x, y, w, h, weight]; absent on picks
  // stored before it, and the weight on picks stored before that.
  b?: [number, number, number, number] | [number, number, number, number, number];
  at: number;
}
function fromStored(v: StoredHomeLogo | undefined): HomeLogo | undefined {
  if (!v || typeof v !== "object" || typeof v.at !== "number") return undefined;
  if (v.p === undefined) return { logo: null, at: v.at };
  if (typeof v.p !== "string" || !/^\/[A-Za-z0-9]+\.png$/.test(v.p) || typeof v.r !== "number" || !(v.r > 0)) return undefined;
  const logo = logoOf({ filePath: v.p, aspectRatio: v.r }, v.i === 1);
  const b = v.b;
  const box =
    Array.isArray(b) && (b.length === 4 || b.length === 5) && b.every((n) => typeof n === "number" && n >= 0 && n <= 1) && b[2] > 0 && b[3] > 0
      ? { x: b[0], y: b[1], w: b[2], h: b[3], ...(b.length === 5 ? { weight: b[4] } : {}) }
      : undefined;
  return logo ? { logo: box ? { ...logo, box } : logo, at: v.at } : undefined;
}
// The picks by show id, kept across restarts and deploys
// (<TVLOG_DATA_DIR>/home-logos.json, written soon and coalesced by
// ../durableStore.ts; read once, at the first home view). Past
// HOME_LOGO_MAX entries new picks stay in memory only.
const storedHomeLogos = (): KeyValueMap<StoredHomeLogo> =>
  singleton("__tvlogHomeLogos", () => openKeyValueMap<StoredHomeLogo>("home-logos"));
const memoryHomeLogos = singleton("__tvlogHomeLogosMemory", () => new Map<number, HomeLogo>());
function homeLogoOf(tmdbId: number): HomeLogo | undefined {
  return memoryHomeLogos.get(tmdbId) ?? fromStored(storedHomeLogos().get(String(tmdbId)));
}
function rememberHomeLogo(
  tmdbId: number,
  picked: { filePath: string; aspectRatio: number; invert: boolean } | null,
  box: LogoBox | null = null,
): void {
  const at = Date.now();
  const stored: StoredHomeLogo = picked
    ? {
        p: picked.filePath,
        r: Math.round(picked.aspectRatio * 1000) / 1000,
        ...(picked.invert ? { i: 1 as const } : {}),
        ...(box ? { b: [box.x, box.y, box.w, box.h, box.weight ?? 0] as [number, number, number, number, number] } : {}),
        at,
      }
    : { at };
  const store = storedHomeLogos();
  if ((store.size ?? 0) < HOME_LOGO_MAX || store.get(String(tmdbId)) !== undefined) {
    store.set(String(tmdbId), stored);
    memoryHomeLogos.delete(tmdbId);
  } else {
    if (memoryHomeLogos.size >= HOME_LOGO_MAX) memoryHomeLogos.delete(memoryHomeLogos.keys().next().value as number);
    const base = picked ? logoOf(picked, picked.invert) : null;
    const logo = base && box ? { ...base, box } : base;
    memoryHomeLogos.set(tmdbId, { logo, at });
  }
}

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
        const picked = await pickCandidate({ tmdbId, originalLanguage: detail.originalLanguage });
        // No box (nothing visible, or the fetch failed): the whole image at
        // weight 0 (sized as before), so the pick isn't asked again.
        const px = picked ? await boxOf(picked.filePath) : null;
        const box: LogoBox | null = !picked
          ? null
          : px
            ? { x: px.x, y: px.y, w: px.w, h: px.h, weight: visualWeight(px, picked.invert) }
            : { x: 0, y: 0, w: 1, h: 1, weight: 0 };
        rememberHomeLogo(tmdbId, picked, box);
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
  const known = homeLogoOf(tmdbId);
  // A logo picked before content boxes (or their weight) were measured:
  // shown as it is, and picked again in the background (once) to add them.
  const needsBox = !!known?.logo && known.logo.box?.weight === undefined;
  if (known && !needsBox && (known.logo || Date.now() - known.at < HOME_LOGO_NONE_MS)) return known.logo;
  if (!homeQueued.has(tmdbId) && homeQueue.length < HOME_LOGO_QUEUE) {
    homeQueued.add(tmdbId);
    homeQueue.push(tmdbId);
    pumpHomeLogos();
  }
  return known?.logo ?? null;
}

/**
 * What this process already knows about a home tile's logo, without
 * queuing anything: the logo, null for "no usable logo" (a fresh answer),
 * undefined when not known yet (a pick queued or still to come). For the
 * home's settle request (GET /api/home-logos): Map lookups only.
 */
export function knownHomeLogo(tmdbId: number): ShowLogo | null | undefined {
  const known = homeLogoOf(tmdbId);
  if (!known) return undefined;
  if (known.logo) return known.logo;
  return Date.now() - known.at < HOME_LOGO_NONE_MS ? null : undefined;
}
