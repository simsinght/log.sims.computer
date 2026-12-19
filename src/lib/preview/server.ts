/**
 * The /og/… card route's work: cache → bounds → data → photos → draw →
 * cache. Every refusal or failure answers with the static default card
 * (public/og/tvlog-card.png) and a short cache, so a preview always shows
 * something and a refused render is retried later, not never.
 *
 * Cache-Control on a drawn card is long (a day in browsers, a week at the
 * CDN for TMDB cards, a day for profiles) so Cloudflare and the crawlers'
 * own caches absorb repeats; the og:image URL carries ?v=CARD_VERSION, so a
 * design change is a new URL.
 */
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "@/lib/durableStore";
import { linkPreviewsOff } from "@/lib/config";
import { addMsSince, count } from "@/lib/metrics/counters";
import { singleton } from "@/lib/singleton";
import { renderCard } from "./card";
import { loadPreview, previewBudget } from "./data";
import { createImageCache, type ImageCache } from "./imageCache";
import { fetchCardImage } from "./remoteImage";
import { imageCacheKey, imageTargetForPath, type ImageTarget } from "./targets";

export const CACHE_MAX_FILES = 500;
export const CACHE_MAX_BYTES = 150 * 1024 * 1024;
const MEMORY_MAX_FILES = 60;
const MEMORY_MAX_BYTES = 15 * 1024 * 1024;

const DAY_S = 86_400;
const TMDB_CARD_AGE_MS = 7 * DAY_S * 1000;
const PROFILE_CARD_AGE_MS = DAY_S * 1000;

const LONG_TMDB = `public, max-age=${DAY_S}, s-maxage=${7 * DAY_S}, stale-while-revalidate=${7 * DAY_S}`;
const LONG_PROFILE = `public, max-age=${DAY_S}, s-maxage=${DAY_S}, stale-while-revalidate=${DAY_S}`;
// A note's card: its URL names the note's version (an edit is a new URL),
// but the note can stop being public, so caches keep it an hour at most and
// never serve it stale; the app checks it is still public on every request.
const NOTE_CARD = "public, max-age=3600, s-maxage=3600";
const NOTE_CARD_AGE_MS = 7 * DAY_S * 1000;
// Refused (rate, queue) or failed: try again soon.
const SHORT = "public, max-age=300, s-maxage=300";
// Nothing to preview (no such show / account): the generic card for an hour.
const MISSING = "public, max-age=3600, s-maxage=3600";
// A note with no card (not public, missing, an older version): short, so a
// note made public shows its card soon.
const MISSING_NOTE = "public, max-age=300, s-maxage=300";

function imageCache(): ImageCache {
  return singleton("__tvlogPreviewCards", () => {
    const base = dataDir();
    return base
      ? createImageCache({ dir: path.join(base, "og-cache"), maxFiles: CACHE_MAX_FILES, maxBytes: CACHE_MAX_BYTES })
      : createImageCache({ dir: null, maxFiles: MEMORY_MAX_FILES, maxBytes: MEMORY_MAX_BYTES });
  });
}

/** Non-sensitive state for /api/healthz-style reporting. */
export function previewCacheStats() {
  return { ...imageCache().stats(), ...previewBudget().state() };
}

let defaultCard: Uint8Array | null = null;
function defaultCardBytes(): Uint8Array {
  defaultCard ??= fs.readFileSync(path.join(process.cwd(), "public/og/tvlog-card.png"));
  return defaultCard;
}

function fallback(cacheControl: string): Response {
  count("preview.cardFallbacks");
  return new Response(defaultCardBytes() as BodyInit, {
    headers: { "Content-Type": "image/png", "Cache-Control": cacheControl, "X-Tvlog-Card": "default" },
  });
}

function card(bytes: Uint8Array, t: ImageTarget, state: "hit" | "drawn"): Response {
  return new Response(bytes as BodyInit, {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": t.kind === "note" ? NOTE_CARD : t.kind === "profile" ? LONG_PROFILE : LONG_TMDB,
      "X-Tvlog-Card": state,
    },
  });
}

/** The client's address as Cloudflare (or the proxy) reports it, for the per-IP render limit. */
export function clientIp(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf.slice(0, 64);
  const xff = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (xff || "unknown").slice(0, 64);
}

/** GET /og/… (anything but the static default card). */
export async function cardResponse(pathname: string, headers: Headers): Promise<Response> {
  const target = imageTargetForPath(pathname);
  if (!target) return new Response("Not found", { status: 404, headers: { "Cache-Control": MISSING } });
  if (linkPreviewsOff()) return fallback(SHORT);

  const cache = imageCache();
  const key = imageCacheKey(target);
  const maxAge = target.kind === "note" ? NOTE_CARD_AGE_MS : target.kind === "profile" ? PROFILE_CARD_AGE_MS : TMDB_CARD_AGE_MS;
  // A note: still public, and still this version, before anything is served
  // (index and caches only); otherwise the generic card, as for a missing one.
  const noteData = target.kind === "note" ? await loadPreview(target) : null;
  if (target.kind === "note" && !noteData) return fallback(MISSING_NOTE);
  const hit = cache.get(key, maxAge);
  if (hit) {
    count("preview.cardHits");
    return card(hit, target, "hit");
  }

  const budget = previewBudget();
  if (budget.admitRender(clientIp(headers))) return fallback(SHORT);

  const result = await budget.withSlot(async (): Promise<Response> => {
    // Drawn by a request that held the slot while this one waited?
    const again = cache.get(key, maxAge);
    if (again) return card(again, target, "hit");
    const data = noteData ?? (await loadPreview(target));
    if (!data) return fallback(target.kind === "note" ? MISSING_NOTE : MISSING);
    const started = performance.now();
    try {
      const [photo, poster, avatar, ...posterImages] = await Promise.all([
        fetchCardImage(data.photo),
        fetchCardImage(data.poster),
        fetchCardImage(data.note?.avatar ?? null),
        ...(data.posters ?? []).map((u) => fetchCardImage(u)),
      ]);
      // A poster that failed is left out; none left: the plain avatar card.
      const posters = posterImages.filter((p): p is string => p !== null);
      const layout = data.layout === "profile" && posters.length === 0 ? "avatar" : data.layout;
      const bytes = await renderCard({ layout, text: data.text, photo, poster, note: data.note, avatar, posters });
      cache.put(key, bytes);
      count("preview.cardRenders");
      if (target.kind === "profile") {
        count(
          layout === "avatar"
            ? "preview.profilePostersNone"
            : data.posterSource === "recent"
              ? "preview.profilePostersRecent"
              : "preview.profilePostersFavorites",
        );
      }
      return card(bytes, target, "drawn");
    } catch (err) {
      console.error("[preview] card render failed", { kind: target.kind, error: (err as Error)?.name ?? "unknown" });
      return fallback(SHORT);
    } finally {
      addMsSince("preview.renderMs", started);
    }
  });
  return result.ok ? result.value : fallback(SHORT);
}
