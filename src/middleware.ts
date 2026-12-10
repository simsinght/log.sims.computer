import { NextResponse, type NextRequest } from "next/server";
import { unsealData } from "iron-session";
import { SESSION_COOKIE, sessionOptions } from "@/lib/sessionOptions";
import { PATH_HEADER, isPublicPath, loginPath } from "@/lib/authGate";
import { originForHeaders } from "@/config/hosts";
import { ACCOUNT_HEADER, BUILD_HEADER, BUILD_ID, accountKey } from "@/lib/offlineHeaders";
import { debugRoutesEnabled } from "@/lib/debugRoutes";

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
  if (isPublicPath(pathname)) {
    // `/` is public (the signed-out landing) but is also the signed-in home,
    // the PWA's start URL: stamp it when signed in so it can be saved.
    if (pathname === "/") {
      const did = await sessionDid(request);
      if (did) return stampOffline(NextResponse.next(), did);
    }
    return NextResponse.next();
  }

  const did = await sessionDid(request);
  if (did) {
    const headers = new Headers(request.headers);
    headers.set(PATH_HEADER, `${pathname}${search}`);
    return stampOffline(NextResponse.next({ request: { headers } }), did);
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
