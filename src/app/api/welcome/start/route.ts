import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { requestOrigin } from "@/lib/requestOrigin";
import { WELCOME_READ_WINDOW_MS } from "@/lib/welcome";

export const runtime = "nodejs";

/**
 * The home sends a session marked `welcome` (its first sign-in here) here,
 * once: the mark is cleared now (never twice, even if the screen is left),
 * one list read is allowed for a few minutes, and the browser goes to
 * /welcome. Without the mark: home.
 */
export async function GET() {
  const origin = await requestOrigin();
  const session = await getSession();
  if (!session.did || !session.welcome) return NextResponse.redirect(new URL("/", origin), { status: 302 });
  session.welcome = undefined;
  session.welcomeUntil = Date.now() + WELCOME_READ_WINDOW_MS;
  await session.save();
  return NextResponse.redirect(new URL("/welcome", origin), { status: 302 });
}
