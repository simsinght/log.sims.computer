import { NextResponse } from "next/server";
import { errorJson, readJson, withAuth } from "@/lib/route";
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
export const PUT = withAuth(async (agent, request) => {
  const body = await readJson<{ displayName?: unknown }>(request);
  if (body instanceof Response) return body;
  if (typeof body !== "object" || body === null || !("displayName" in body)) {
    return errorJson("displayName is required (null to clear)");
  }
  const parsed = parseOwnDisplayName(body.displayName);
  if (!parsed.ok) return errorJson(parsed.error);
  try {
    const displayName = await writeOwnDisplayName(agent, parsed.value);
    return NextResponse.json({ displayName });
  } catch (err) {
    console.error("[settings/display-name] write failed", errFields(err));
    return upstreamError(err, { message: "Couldn't save your name to your PDS. Try again in a moment." });
  }
});
