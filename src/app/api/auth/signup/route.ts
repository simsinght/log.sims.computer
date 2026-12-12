import { NextRequest, NextResponse } from "next/server";
import { authorizeWithFallback } from "@/lib/atproto/oauth";
import { requestOrigin } from "@/lib/requestOrigin";
import { NEXT_COOKIE, UPGRADE_COOKIE, safeNextPath } from "@/lib/authGate";
import { tiers } from "@/lib/tiers/server";
import { isProduction } from "@/lib/config";
import { signupProviderById, signupServiceUrl } from "@/lib/signupProviders";

export const runtime = "nodejs";

// "Create an account" (/login's provider chooser): the normal OAuth sign-in,
// started against the chosen provider's server instead of a handle, with
// prompt=create so the provider opens its sign-up step. When the person
// finishes there, the provider returns them through /api/auth/callback like
// any sign-in, signed in, and a first sign-in lands in /welcome.
//
// - Only providers listed in @/lib/signupProviders: `provider` is an id, never
//   a host, so this route can't be pointed anywhere else. The request then
//   goes through the same client as a sign-in (SSRF guard, metadata and
//   issuer checks, PKCE, DPoP, the state store); nothing is relaxed for it.
// - The default client and its scopes: a new account has no settings record
//   and none of these hosts is a spaces host, which is what a fresh sign-in
//   picks for it too (/api/auth/login chooseClientTag).
// - The guest ceiling first: a brand-new account is always a new guest, so
//   with no place left it would be refused after signing up. The callback
//   still decides authoritatively.
// - Any failure (unknown provider, the server down, the request refused):
//   back to /login, where the chooser links the provider's own sign-up page.

function back(origin: string, query: string): NextResponse {
  return NextResponse.redirect(new URL(`/login?${query}`, origin), { status: 302 });
}

export async function GET(request: NextRequest) {
  const params = new URL(request.url).searchParams;
  const origin = await requestOrigin();
  const provider = signupProviderById(params.get("provider"));
  if (!provider) return back(origin, "signup=error");

  try {
    if (!tiers().acceptingNewGuests()) {
      console.info("[signup] not started: guest ceiling reached");
      return back(origin, "error=closed");
    }
  } catch {
    // Never block over this; the callback checks again.
  }

  try {
    const url = await authorizeWithFallback("default", signupServiceUrl(provider), origin, {
      prompt: "create",
    });
    const res = NextResponse.redirect(url, { status: 302 });
    const safeNext = safeNextPath(params.get("next"));
    if (safeNext) {
      res.cookies.set(NEXT_COOKIE, safeNext, {
        httpOnly: true,
        sameSite: "lax",
        secure: isProduction(),
        path: "/api/auth/",
        maxAge: 600,
      });
    } else {
      res.cookies.delete({ name: NEXT_COOKIE, path: "/api/auth/" });
    }
    res.cookies.delete({ name: UPGRADE_COOKIE, path: "/api/auth/" });
    return res;
  } catch (err) {
    const e = err as { status?: number; error?: string; message?: string };
    console.error("[signup] authorize failed", {
      provider: provider.id,
      status: e?.status,
      error: e?.error,
      message: e?.message,
    });
    return back(origin, `signup=${encodeURIComponent(provider.id)}`);
  }
}
