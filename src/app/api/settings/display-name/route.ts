import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { errFields } from "@/lib/atproto/spaces";
import { upstreamError } from "@/lib/apiErrors";
import { parseOwnDisplayName } from "@/lib/displayName";
import { writeOwnDisplayName } from "@/lib/displayNameServer";

export const runtime = "nodejs";

/**
 * Settings' Display name field. PUT { displayName: string | null }: sets
 * the optional displayName of the account's public at.stim.tv.settings/self
 * record (trimmed; empty or null removes it, so Bluesky's name is shown),
 * keeping every other field (src/lib/displayNameServer.ts). Refused with
 * 400 when it has line breaks or other invisible characters, or is over 64
 * characters. Answers { displayName } as it now is.
 */
export async function PUT(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  let body: { displayName?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (typeof body !== "object" || body === null || !("displayName" in body)) {
    return NextResponse.json({ error: "displayName is required (null to clear)" }, { status: 400 });
  }
  const parsed = parseOwnDisplayName(body.displayName);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    const displayName = await writeOwnDisplayName(agent as typeof agent & { did: string }, parsed.value);
    return NextResponse.json({ displayName });
  } catch (err) {
    console.error("[settings/display-name] write failed", errFields(err));
    return upstreamError(err, { message: "Couldn't save your name to your PDS. Try again in a moment." });
  }
}
