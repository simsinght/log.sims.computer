// Letterboxd has no public lookup API, but https://letterboxd.com/tmdb/{id}/
// redirects to the film's own page. We resolve that redirect server-side so
// the link can point straight at /film/{slug}/ — the path Letterboxd's iOS app
// claims as a universal link, so a tap opens the app when it is installed. (A
// redirect that happens after the tap never hands off to the app.)

const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const FILM_URL_RE = /^https:\/\/letterboxd\.com\/film\/[a-z0-9-]+\/$/;

const cache = new Map<number, string>();

/** The redirecting URL: always works in a browser, never opens the app. */
export function letterboxdFallbackUrl(tmdbId: number): string {
  return `https://letterboxd.com/tmdb/${tmdbId}/`;
}

/** The film's own Letterboxd URL, or the redirecting one if it can't be resolved. */
export async function letterboxdFilmUrl(tmdbId: number): Promise<string> {
  const hit = cache.get(tmdbId);
  if (hit) return hit;
  const fallback = letterboxdFallbackUrl(tmdbId);
  try {
    const res = await fetch(fallback, {
      redirect: "manual",
      headers: { "user-agent": UA, accept: "text/html" },
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    const location = res.headers.get("location");
    if (location) {
      const url = new URL(location, fallback).toString();
      if (FILM_URL_RE.test(url)) {
        cache.set(tmdbId, url);
        return url;
      }
    }
  } catch {
    // Blocked, slow or offline: the redirecting link still works.
  }
  return fallback;
}
