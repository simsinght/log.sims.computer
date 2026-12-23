import { NextRequest, NextResponse } from "next/server";
import { authorizeSignIn } from "@/lib/atproto/oauth";
import { oauthErrorFields } from "@/lib/atproto/oauthErrorReason";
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
// - The full grant (notes permissions included), as every sign-in asks, with
//   the basic grant as the fallback (@/lib/atproto/oauth authorizeSignIn). A
//   new account has no settings record and none of these hosts is a spaces
//   host, so its intent is "default".
// - The guest ceiling first: a brand-new account is always a new guest, so
//   with no place left it would be refused after signing up. The callback
//   still decides authoritatively.
// - Any failure (unknown provider, the server down, the request refused):
//   back to /login, where the chooser links the provider's own sign-up page.

function back(origin: string, query: string): NextResponse {
  return NextResponse.redirect(new URL(`/?${query}`, origin), { status: 302 });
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
    // The full grant up front, like every sign-in, falling back to the basic
    // one where the provider won't take it (@/lib/atproto/grantFallback).
    const { url } = await authorizeSignIn(signupServiceUrl(provider), origin, {
      intent: "default",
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
    // A reason and status only, never the error's message
    // (src/lib/atproto/oauthErrorReason.ts).
    console.error("[signup] authorize failed", {
      provider: provider.id,
      ...oauthErrorFields(err),
    });
    return back(origin, `signup=${encodeURIComponent(provider.id)}`);
  }
}
