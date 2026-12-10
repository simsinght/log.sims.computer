import { NextResponse, type NextRequest } from "next/server";
import { safeNextPath } from "@/lib/authGate";
import { establishPasswordSession } from "@/lib/atproto/passwordSession";
import { requestOrigin } from "@/lib/requestOrigin";
import { testLoginCredentials } from "@/lib/debugRoutes";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  // 404 unless the debug routes are on (next dev, or TVLOG_DEBUG_ROUTES=on
  // in a preview) and the test account's credentials are configured.
  const creds = testLoginCredentials();
  if (!creds) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const { handle, password } = creds;

  try {
    await establishPasswordSession(handle, password);
    // Debug only: rehearse the first-sign-up welcome with this (returning) account.
    if (request.nextUrl.searchParams.get("welcome") === "1") {
      const session = await getSession();
      session.welcome = true;
      await session.save();
    }
    const next = safeNextPath(request.nextUrl.searchParams.get("next")) ?? "/";
    return NextResponse.redirect(new URL(next, await requestOrigin()), { status: 302 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Login failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
