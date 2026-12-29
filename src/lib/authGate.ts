// Pure helpers shared by middleware, pages and the auth routes: which paths
// are reachable signed out, and how a "return here after sign-in" path is
// validated. No next/headers or Node-only imports.

// Request header the middleware stamps on gated requests so server pages know
// their own path (for /login?next=...) without threading params through.
export const PATH_HEADER = "x-tvlog-path";

// Cookie the login route parks a validated return path in for the OAuth
// callback (kept out of the OAuth state on purpose).
export const NEXT_COOKIE = "tvlog_next";

// Cookie /api/auth/upgrade sets (to the signed-in DID) so the callback knows
// it is finishing a private-notes upgrade rather than a sign-in.
export const UPGRADE_COOKIE = "tvlog_upgrade";

// What that upgrade is for: "private" (Settings: private notes; also what an
// absent cookie means), "friends" (Settings: friends-only notes by default),
// or "grant" (an editor or a show page: just the newer grant, then back to
// the page it came from), or "lists" (a list's Friends / Private choice:
// the list grants, then back to the page it came from).
export const UPGRADE_PURPOSE_COOKIE = "tvlog_upgrade_for";
export type UpgradePurpose = "private" | "friends" | "grant" | "lists";
export function parseUpgradePurpose(raw: unknown): UpgradePurpose {
  return raw === "friends" || raw === "grant" || raw === "lists" ? raw : "private";
}

// Exact paths reachable without a session. Everything not listed here (or
// under a prefix below) needs a signed-in session: pages redirect to /login,
// /api/* and /_next/image answer 401.
const PUBLIC_EXACT = new Set<string>([
  "/", // signed-out landing (Sign in button); signed-in home
  "/login",
  "/install", // PWA install instructions, linked from the install banner
  "/api/healthz", // deploy health check
  // Resource metrics: checks the owner's session or the operator's bearer
  // token itself and answers everyone else 404 (src/lib/metrics/auth.ts).
  "/api/metrics",
  // The operator's Popfeed backfill: the same owner-or-token check, 404 otherwise.
  "/api/admin/popfeed-backfill",
  "/manifest.webmanifest",
  "/icon.svg",
  "/apple-icon.png",
  "/sw.js",
  "/offline.html",
  // Probed by browsers / iOS without cookies; let them 404 instead of
  // redirecting to an HTML login page.
  "/favicon.ico",
  "/robots.txt",
  "/apple-touch-icon.png",
  "/apple-touch-icon-precomposed.png",
]);

const PUBLIC_PREFIXES = [
  // OAuth + sign-in endpoints: login, prewarm, callback, password-login, test-login,
  // logout, session probe, expired, both client metadata documents and jwks.
  // The atproto authorization server fetches the metadata/jwks without
  // cookies; gating them would break sign-in for everyone.
  "/api/auth/",
  "/icons/", // manifest icons
  "/splash/", // iOS launch images, fetched by the home-screen app
  // Link-preview cards: the static default card and the per-page ones
  // (/og/show/…, /og/person/…, /og/profile/…; src/lib/preview), fetched by
  // crawlers without cookies. The per-page preview shells are not listed:
  // the middleware rewrites a signed-out GET of a shareable page to its
  // shell itself (src/lib/preview/targets.ts).
  "/og/",
  "/install/", // install-page screenshots
  "/signup-providers/", // provider marks in /login's "Create an account"
  "/_next/static/", // build assets (the login page needs them)
  "/_next/webpack-hmr", // dev only
  "/__nextjs", // dev overlay endpoints (dev only)
];

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  return PUBLIC_PREFIXES.some((p) => pathname.startsWith(p));
}

/**
 * A same-origin, relative path that is safe to redirect to after sign-in, or
 * null. Rejects absolute URLs, protocol-relative (`//host`) and backslash
 * tricks, control characters, and anything under /api/ or /login.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) {
    return null;
  }
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (raw.includes("\\")) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, "http://tvlog.invalid");
  } catch {
    return null;
  }
  if (url.origin !== "http://tvlog.invalid") return null;
  const path = url.pathname;
  if (path === "/login" || path.startsWith("/api/") || path.startsWith("/_next/")) {
    return null;
  }
  return `${path}${url.search}${url.hash}`;
}

/**
 * The sign-in screen ("/" when signed out; /login is only an alias),
 * carrying a validated return path when there is one worth keeping.
 */
export function loginPath(next: string | null | undefined): string {
  const safe = safeNextPath(next);
  return safe && safe !== "/" ? `/?next=${encodeURIComponent(safe)}` : "/";
}

/** The sign-in screen with an error or notice code (and `next` when given). */
export function loginErrorPath(code: string, next?: string | null): string {
  const q = new URLSearchParams({ error: code });
  const safe = safeNextPath(next);
  if (safe && safe !== "/") q.set("next", safe);
  return `/?${q}`;
}
