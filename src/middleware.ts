import { NextResponse, type NextRequest } from "next/server";
import { unsealData } from "iron-session";
import { SESSION_COOKIE, sessionOptions } from "@/lib/sessionOptions";
import { PATH_HEADER, isPublicPath, loginPath, safeNextPath } from "@/lib/authGate";
import { originForHeaders } from "@/config/hosts";
import { ACCOUNT_HEADER, BUILD_HEADER, BUILD_ID, accountKey } from "@/lib/offlineHeaders";
import { debugRoutesEnabled } from "@/lib/debugRoutes";
import { PREVIEW_PREFIX, previewTargetForPath } from "@/lib/preview/targets";
import { linkPreviewsOff } from "@/lib/config";
import { count } from "@/lib/metrics/counters";
import { takeSignedOutImage, takeSignedOutRender } from "@/lib/signedOutLimit";

// Signed-out preview shells (show, season, episode, person, profile, note).
export const SIGNED_OUT_CACHE = "public, max-age=0, s-maxage=60, stale-while-revalidate=300";

// Default-deny gate: everything except the public allowlist in
// @/lib/authGate needs a session cookie that unseals with the server's
// SESSION_SECRET and carries a DID. A forged or garbage cookie fails the
// unseal and is treated as signed out.
//
// What this cannot see: whether the OAuth token behind a well-formed cookie
// still exists (revoked, failed to refresh, or — without TVLOG_DATA_DIR —
// wiped by a restart). Pages and API routes do that real check themselves via
// getAuthedAgent().

async function sessionDid(request: NextRequest): Promise<string | null> {
  const seal = request.cookies.get(SESSION_COOKIE)?.value;
  if (!seal) return null;
  try {
    const data = await unsealData<{ did?: unknown }>(seal, {
      password: sessionOptions.password,
      ttl: sessionOptions.ttl,
    });
    return typeof data.did === "string" && data.did ? data.did : null;
  } catch {
    return null;
  }
}

// Signed-in responses carry the account key and build id, which the service
// worker needs to save the page for offline use under the right account
// (docs/architecture.md "Offline"). Responses without them are never saved.
async function stampOffline(res: NextResponse, did: string): Promise<NextResponse> {
  res.headers.set(ACCOUNT_HEADER, await accountKey(did));
  res.headers.set(BUILD_HEADER, BUILD_ID);
  return res;
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Debug routes are absent in production unless TVLOG_DEBUG_ROUTES=on
  // (@/lib/debugRoutes): 404 for everyone, before the sign-in gate.
  if ((pathname === "/api/debug" || pathname.startsWith("/api/debug/")) && !debugRoutesEnabled()) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  // The preview shells are reached only through the rewrite below.
  if (pathname === PREVIEW_PREFIX || pathname.startsWith(`${PREVIEW_PREFIX}/`)) {
    return new NextResponse("Not found", { status: 404 });
  }
  if (isPublicPath(pathname)) {
    // `/` is public (the signed-out landing) but is also the signed-in home,
    // the PWA's start URL: stamp it when signed in so it can be saved.
    if (pathname === "/") {
      const did = await sessionDid(request);
      if (did) {
        // Signed in with a return path (a sign-in screen link, or an icon
        // saved from one): go there.
        const next = safeNextPath(request.nextUrl.searchParams.get("next"));
        if (next && next !== "/") {
          return NextResponse.redirect(new URL(next, originForHeaders(request.headers)), { status: 307 });
        }
        return stampOffline(NextResponse.next(), did);
      }
    }
    // /login is an alias of the sign-in screen at "/" (old links, icons
    // saved from it, bookmarks). Signed out: "/" with the same query (next,
    // error, the operator's password key...). Signed in: on to `next`, or
    // home; an installed app whose icon was added on /login used to show the
    // sign-in screen to someone signed in. A cookie whose session is gone
    // doesn't loop: "/" sends it to /api/auth/expired, which clears it and
    // comes back to the sign-in screen signed out.
    if (pathname === "/login") {
      const origin = originForHeaders(request.headers);
      const did = await sessionDid(request);
      if (did) {
        const next = safeNextPath(request.nextUrl.searchParams.get("next")) ?? "/";
        return NextResponse.redirect(new URL(next, origin), { status: 307 });
      }
      return NextResponse.redirect(new URL(`/${search}`, origin), { status: 307 });
    }
    return NextResponse.next();
  }

  const did = await sessionDid(request);
  if (did) {
    const headers = new Headers(request.headers);
    headers.set(PATH_HEADER, `${pathname}${search}`);
    return stampOffline(NextResponse.next({ request: { headers } }), did);
  }

  // The image optimizer for a signed-out visitor: the read-only pages'
  // posters, stills and avatars (next.config.ts allows only TMDB and
  // cdn.bsky.app images; optimized copies are cached on disk and marked
  // cacheable for a month, so Cloudflare answers repeats). Limited per
  // address on its own allowance.
  if (pathname === "/_next/image" && (request.method === "GET" || request.method === "HEAD")) {
    if (!takeSignedOutImage(request.headers)) {
      count("signedOut.limited");
      return new NextResponse(null, { status: 429, headers: { "Retry-After": "30", "Cache-Control": "no-store" } });
    }
    return NextResponse.next();
  }

  // A shareable page (a show, season, episode, person or profile) asked for
  // without a session — a link-preview crawler, or someone who tapped a
  // shared link: its preview shell (src/app/preview), public data only, with
  // a "Sign in to tvlog" link back here. Document GETs only; RSC payload
  // requests still redirect.
  if (
    (request.method === "GET" || request.method === "HEAD") &&
    !request.headers.has("rsc") &&
    !linkPreviewsOff() &&
    previewTargetForPath(pathname)
  ) {
    // Signed-out renders are limited per address (crawlers and scripts are
    // meant to be answered by Cloudflare's cache before they get here).
    if (!takeSignedOutRender(request.headers)) {
      count("signedOut.limited");
      return new NextResponse("Slow down a little, try again in a minute.", {
        status: 429,
        headers: { "Retry-After": "30", "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    count("preview.shells");
    // Same-origin rewrite. (Run the server with HOSTNAME=0.0.0.0, as the
    // container does: with 127.0.0.1 Next's own URL normalising makes any
    // middleware rewrite look cross-origin and it is proxied instead.)
    const res = NextResponse.rewrite(new URL(`${PREVIEW_PREFIX}${pathname}`, request.url));
    // Public data only, the same for every signed-out visitor: cacheable at
    // Cloudflare for a minute (and served stale for five while it
    // refreshes), never in a browser (max-age=0). Signed-in responses for the
    // same URL stay private (Next's no-store); Vary: Cookie for any cache
    // that honours it, and see docs/deploy.md for the Cloudflare rule that
    // keeps a signed-in request from ever getting the cached page.
    res.headers.set("Cache-Control", SIGNED_OUT_CACHE);
    res.headers.set("Vary", "Cookie");
    res.headers.set("X-Robots-Tag", "noindex, nofollow");
    return res;
  }

  // Data and the image optimizer answer 401 rather than an HTML redirect.
  if (pathname.startsWith("/api/") || pathname.startsWith("/_next/")) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  // On the configured origin this request came in on (never a raw Host).
  return NextResponse.redirect(
    new URL(loginPath(`${pathname}${search}`), originForHeaders(request.headers)),
    { status: 307 },
  );
}

export const config = {
  // Node runtime (stable in Next 15.5): SESSION_SECRET is read at runtime from
  // the container env, exactly as the route handlers read it.
  runtime: "nodejs",
  // The Trakt upload (POST /api/import, exactly) skips the middleware: a
  // request that passes through it has its body buffered and re-streamed by
  // Next, and uploads through that path failed in production (an unparseable
  // body, then a non-JSON error). The route authenticates itself with
  // getAuthedAgent and answers 401 the same way. /api/import/status stays
  // behind the gate.
  matcher: ["/((?!_next/static/|api/import$).*)"],
};
