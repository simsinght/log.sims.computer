import { NextRequest, NextResponse } from "next/server";
import { authedAgentOrResponse, errorJson, readJson } from "@/lib/route";
import { deleteFollow, putFollow } from "@/lib/atproto/follows";
import { followErrorResponse } from "@/lib/followApi";
import { parseFollowSubject } from "@/lib/follows";
import { syncFollowsFor } from "@/lib/friends/server";
import { forgetFollowState } from "@/lib/social/follow";
import { getStore } from "@/lib/appview/service";
import { notifyFollow, retractFollow } from "@/lib/notifications/record";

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
  const agent = await authedAgentOrResponse();
  if (agent instanceof Response) return agent;
  const parsed = parseFollowSubject(did, agent.did);
  if (!parsed.ok) return errorJson(parsed.error);
  let rkey: string;
  try {
    rkey = (op === "put" ? await putFollow(agent, agent.did, parsed.did) : await deleteFollow(agent, agent.did, parsed.did)).rkey;
  } catch (err) {
    return followErrorResponse(err);
  }
  forgetFollowState(agent.did);
  // The person followed is told (in-app, when they are signed in here); an
  // unfollow takes that back. The appview's write-through does the same for
  // an account it has registered; this covers one it hasn't yet (dedupe makes
  // the second a no-op).
  //
  // The edge first, then the notification: the follower's index may not
  // have taken the record in (no write-through for an account not
  // registered here yet, e.g. one still signing up), and the followed
  // person's home reads its "Follows you" tile from the edges; it refreshes
  // when the bell sees the notification (HomeFreshness), so the edge must
  // already be there.
  const store = getStore();
  if (store) {
    try {
      if (op === "put") {
        if (!store.tvFollows(agent.did, parsed.did)) store.ownFollowApply(agent.did, rkey, parsed.did, Date.now());
      } else store.ownFollowApply(agent.did, rkey, null, 0);
    } catch {
      // the index catches up from the record (backfill, the network feed)
    }
    if (op === "put") notifyFollow(store, agent.did, parsed.did);
    else retractFollow(store, agent.did, parsed.did);
  }
  // The Activity row is tvlog follows: take this one in now.
  syncFollowsFor(agent.did);
  return NextResponse.json({ following: op === "put" });
}

// The body is read before the session is checked (a malformed body is a 400
// even signed out).
export async function PUT(request: NextRequest) {
  const body = await readJson(request);
  if (body instanceof Response) return body;
  const did = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as { did?: unknown }).did : undefined;
  return write(did, "put");
}

export async function DELETE(request: NextRequest) {
  return write(request.nextUrl.searchParams.get("did") ?? undefined, "delete");
}
