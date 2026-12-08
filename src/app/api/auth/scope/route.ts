import { NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { sessionCanWriteLists } from "@/lib/atproto/listCopy";

export const runtime = "nodejs";

/**
 * Whether the signed-in session should sign in again: its OAuth token was
 * granted before tvlog's lists moved to its own at.stim.tv.list /
 * .listItem records, so it can't write them (src/lib/atproto/scopes.ts
 * scopeCanWriteLists). Reads keep working without it; the app shows a
 * one-tap "sign in again" card (src/components/ReauthPrompt.tsx) that goes
 * straight through authorization for this account and back to the page.
 * App-password sessions can write anything: never.
 *
 * Answers { reauth: boolean }. Never an error: when it can't tell, false.
 */
export async function GET() {
  try {
    const session = await getSession();
    if (!session.did || session.method !== "oauth") return NextResponse.json({ reauth: false });
    const agent = await getAuthedAgent();
    if (!agent) return NextResponse.json({ reauth: false });
    return NextResponse.json({ reauth: !(await sessionCanWriteLists(agent)) });
  } catch {
    return NextResponse.json({ reauth: false });
  }
}
