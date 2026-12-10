import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { setBlueskySuggest } from "@/lib/friends/server";

export const runtime = "nodejs";

/**
 * Bluesky suggestions, the viewer's own choice (src/lib/friends/core.ts):
 * PUT turns them on ("See who you know on tvlog?" → Check, or Find friends)
 * and reads their public Bluesky follows once (bounded wait); DELETE turns
 * them off ("Not now", "Stop suggesting from Bluesky") and deletes the
 * stored list. Stored in the appview only, never in a record. Nothing is
 * ever followed by this.
 */
function set(on: boolean) {
  return withAuth(async (agent) => {
    const r = await setBlueskySuggest(agent.did, on);
    if (!r.ok) return errorJson("Not available right now", 503);
    // found: their Bluesky follows on tvlog they don't follow here yet (a count).
    return NextResponse.json({ bluesky: on ? "on" : "off", found: r.found });
  });
}

export const PUT = set(true);
export const DELETE = set(false);
