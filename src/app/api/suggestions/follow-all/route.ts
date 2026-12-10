import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { followAllFromBluesky } from "@/lib/followAll";
import { REAUTH_FOLLOW_MESSAGE } from "@/lib/followApi";

export const runtime = "nodejs";

/**
 * POST: "Follow all" (src/lib/followAll.ts). Runs to the end on the server
 * even if the page is left. 403 { reauth: true } (no X-Tvlog-Reauth header)
 * when this sign-in can't write follows: the client signs in again and
 * posts once more.
 */
export const POST = withAuth(async (agent) => {
  const r = await followAllFromBluesky(agent);
  if (!r.ok) {
    return r.reason === "reauth"
      ? NextResponse.json({ error: REAUTH_FOLLOW_MESSAGE, reauth: true }, { status: 403 })
      : errorJson("Not available right now", 503);
  }
  return NextResponse.json(r);
});
