import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { loginPath, safeNextPath } from "@/lib/authGate";
import { requestOrigin } from "@/lib/requestOrigin";
import { count } from "@/lib/metrics/counters";
import { retryPage } from "./retryPage";

export const runtime = "nodejs";

// Landing spot for a page that found a well-formed cookie the server couldn't
// back. Tries again: a live session just continues to `next`, so a stray link
// here can't sign anyone out. A session that is really gone (revoked, its
// refresh refused, deleted) clears the cookie and goes to /login. A passing
// failure (the account's server unreachable, slow or answering 5xx) keeps
// the cookie and answers a plain "try again" page instead: never /login.
export async function GET(request: NextRequest) {
  const next = safeNextPath(request.nextUrl.searchParams.get("next")) ?? "/";
  const origin = await requestOrigin();
  try {
    const agent = await getAuthedAgent();
    if (agent?.did) {
      return NextResponse.redirect(new URL(next, origin), { status: 302 });
    }
  } catch {
    // getAuthedAgent throws only when the session couldn't be restored for a
    // passing reason (SessionUnavailableError; it clears the cookie itself
    // when the session is gone): keep the cookie, offer to try again.
    count("auth.retryShown");
    return retryPage(next, (await getSession()).did ?? null);
  }
  const session = await getSession();
  session.destroy();
  return NextResponse.redirect(new URL(loginPath(next), origin), {
    status: 302,
  });
}
