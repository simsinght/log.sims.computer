import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { deleteFollow, putFollow } from "@/lib/atproto/follows";
import { followErrorResponse } from "@/lib/followApi";
import { parseFollowSubject } from "@/lib/follows";
import { syncFollowsFor } from "@/lib/friends/server";
import { forgetFollowState } from "@/lib/social/follow";

export const runtime = "nodejs";

/**
 * Follows on tvlog: PUT { did } follows that account, DELETE ?did= unfollows
 * it. Both idempotent (the record key is the subject; src/lib/follows.ts),
 * written to the signed-in account's public repo through the write seam
 * (write budget, metrics, appview write-through). Following yourself is
 * refused.
 *
 * A session granted before follows existed can't write them. Then: 403
 * `{ reauth: true }` WITHOUT the X-Tvlog-Reauth header, so the app's global
 * "tvlog was updated" card (ReauthPrompt) stays away; the Follow button
 * offers the sign-in itself and comes back to the same profile. Everything
 * else keeps working on such a session.
 */
async function write(did: unknown, op: "put" | "delete"): Promise<Response> {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const parsed = parseFollowSubject(did, agent.did);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    if (op === "put") await putFollow(agent, agent.did, parsed.did);
    else await deleteFollow(agent, agent.did, parsed.did);
  } catch (err) {
    return followErrorResponse(err);
  }
  forgetFollowState(agent.did);
  // The Friends row follows tvlog follows too: take this one in now.
  syncFollowsFor(agent.did);
  return NextResponse.json({ following: op === "put" });
}

export async function PUT(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const did = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as { did?: unknown }).did : undefined;
  return write(did, "put");
}

export async function DELETE(request: NextRequest) {
  return write(request.nextUrl.searchParams.get("did") ?? undefined, "delete");
}
