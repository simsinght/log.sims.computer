import { NextResponse } from "next/server";
import { getSpacesOAuthClient } from "@/lib/atproto/oauth";
import { getSession } from "@/lib/session";
import { BASE_URL } from "@/config/baseUrl";
import { NEXT_COOKIE, UPGRADE_COOKIE } from "@/lib/authGate";
import { errFields } from "@/lib/atproto/spaces";

export const runtime = "nodejs";

function toSettings(notes: string): NextResponse {
  return NextResponse.redirect(new URL(`/settings?notes=${notes}`, BASE_URL), {
    status: 303,
  });
}

/**
 * Turning private notes on, step one: an incremental re-authorization of the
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
export async function POST() {
  const session = await getSession();
  if (!session.did) {
    return NextResponse.redirect(new URL("/login", BASE_URL), { status: 303 });
  }
  if (session.method !== "oauth") return toSettings("app-password");
  try {
    const client = await getSpacesOAuthClient();
    const url = await client.authorize(session.did);
    const res = NextResponse.redirect(url, { status: 303 });
    const cookie = {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: process.env.NODE_ENV === "production",
      path: "/api/auth/",
      maxAge: 600,
    };
    // The DID it is for: the callback only finishes an upgrade for the same
    // account (someone can pick another account on the consent screen).
    res.cookies.set(UPGRADE_COOKIE, session.did, cookie);
    res.cookies.set(NEXT_COOKIE, "/settings", cookie);
    return res;
  } catch (err) {
    console.error("[upgrade] authorize failed", errFields(err));
    return toSettings("error");
  }
}
