/**
 * The photos a card draws (TMDB backdrops, stills, posters and profile
 * photos; Bluesky avatars), fetched server-side from two fixed hosts only:
 *
 *   https://image.tmdb.org/t/p/<size>/<file>.jpg|png
 *   https://cdn.bsky.app/img/avatar/plain/<did>/<cid>[@jpeg|@png]
 *
 * Anything else (another host, a port, credentials, a query, a redirect) is
 * refused before any request. A timeout and a byte cap bound each fetch, and
 * the body must start like a JPEG or PNG. Any failure → null, and the card
 * is drawn without that image. Node built-ins only (strip-types).
 */

export const IMAGE_TIMEOUT_MS = 5_000;
export const IMAGE_MAX_BYTES = 3 * 1024 * 1024;

const TMDB_PATH = /^\/t\/p\/(w\d{2,4}|h\d{2,4}|original)\/[A-Za-z0-9_-]{1,64}\.(jpg|png)$/;
const BSKY_PATH = /^\/img\/(avatar|avatar_thumbnail)\/plain\/did:[a-z0-9:.%-]{1,270}\/[a-z0-9]{10,100}(@(jpeg|png))?$/;

/** True for an image URL a card may fetch. */
export function isAllowedImageUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.port || u.username || u.password || u.search || u.hash) return false;
  if (u.hostname === "image.tmdb.org") return TMDB_PATH.test(u.pathname);
  if (u.hostname === "cdn.bsky.app") return BSKY_PATH.test(u.pathname);
  return false;
}

function sniff(b: Uint8Array): "image/jpeg" | "image/png" | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  return null;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** The image as a data: URI for the renderer, or null. Never throws. */
export async function fetchCardImage(
  url: string | null | undefined,
  fetchImpl: FetchLike = fetch,
): Promise<string | null> {
  if (!url || !isAllowedImageUrl(url)) return null;
  // Bluesky's CDN answers WebP unless the URL asks for a format; the
  // renderer wants JPEG or PNG.
  const src = url.startsWith("https://cdn.bsky.app/") && !/@(jpeg|png)$/.test(url) ? `${url}@jpeg` : url;
  try {
    const res = await fetchImpl(src, {
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
      headers: { Accept: "image/jpeg,image/png" },
    });
    if (!res.ok || !res.body) return null;
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > IMAGE_MAX_BYTES) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > IMAGE_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
    const body = Buffer.concat(chunks);
    const type = sniff(body);
    return type ? `data:${type};base64,${body.toString("base64")}` : null;
  } catch {
    return null;
  }
}
