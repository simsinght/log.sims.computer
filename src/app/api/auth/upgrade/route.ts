import { NextResponse } from "next/server";
import { authorizeWithFallback } from "@/lib/atproto/oauth";
import { getSession } from "@/lib/session";
import { requestOrigin } from "@/lib/requestOrigin";
import {
  NEXT_COOKIE,
  UPGRADE_COOKIE,
  UPGRADE_PURPOSE_COOKIE,
  parseUpgradePurpose,
  safeNextPath,
  loginPath,
} from "@/lib/authGate";
import { oauthErrorFields } from "@/lib/atproto/oauthErrorReason";
import { isProduction } from "@/lib/config";

export const runtime = "nodejs";

function toSettings(notes: string, origin: string): NextResponse {
  return NextResponse.redirect(new URL(`/settings?notes=${notes}`, origin), {
    status: 303,
  });
}

/**
 * Turning private notes on (or friends-only notes; or just picking up the
 * newer grant from a note editor), step one: an incremental re-authorization of the
 * signed-in account through the spaces OAuth client (whose scope carries the
 * diary-space grants plus every public-repo grant the app uses, so the new
 * token can replace the old one). The callback finishes the job: it confirms
 * the space with the authenticated probe, ensures the diary space and only
 * then writes the settings record (@/lib/privateNotesSettings), and comes
 * back to Settings with ?notes=<result>.
 *
 * POST only (a form in Settings), so a link elsewhere can't start a consent
 * flow. The middleware lets /api/auth/* through signed out; this checks the
 * session itself.
 */
export async function POST(request: Request) {
  // Form fields (all optional): `for` = "private" (default) | "friends" |
  // "grant" | "lists", and `next` = where a "grant" or "lists" upgrade comes back to (a
  // same-origin path; Settings otherwise).
  let purpose = parseUpgradePurpose(undefined);
  let next = "/settings";
  try {
    const form = await request.formData();
    purpose = parseUpgradePurpose(form.get("for"));
    if (purpose === "grant" || purpose === "lists") next = safeNextPath(String(form.get("next") ?? "")) ?? "/";
  } catch {
    // no form body: the private-notes upgrade, as before
  }
  const session = await getSession();
  // This host's spaces client: the callback comes back here, and the session
  // it stores is then recorded as issued by (this host, spaces).
  const origin = await requestOrigin();
  if (!session.did) {
    return NextResponse.redirect(new URL(loginPath(null), origin), { status: 303 });
  }
  if (session.method !== "oauth") return toSettings("app-password", origin);
  try {
    const url = await authorizeWithFallback("spaces", session.did, origin);
    const res = NextResponse.redirect(url, { status: 303 });
    const cookie = {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: isProduction(),
      path: "/api/auth/",
      maxAge: 600,
    };
    // The DID it is for: the callback only finishes an upgrade for the same
    // account (someone can pick another account on the consent screen).
    res.cookies.set(UPGRADE_COOKIE, session.did, cookie);
    res.cookies.set(UPGRADE_PURPOSE_COOKIE, purpose, cookie);
    res.cookies.set(NEXT_COOKIE, next, cookie);
    return res;
  } catch (err) {
    console.error("[upgrade] authorize failed", oauthErrorFields(err));
    return toSettings("error", origin);
  }
}
