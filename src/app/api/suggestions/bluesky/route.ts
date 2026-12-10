import { NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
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
async function set(on: boolean): Promise<Response> {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  const r = await setBlueskySuggest(agent.did, on);
  if (!r.ok) return NextResponse.json({ error: "Not available right now" }, { status: 503 });
  // found: their Bluesky follows on tvlog they don't follow here yet (a count).
  return NextResponse.json({ bluesky: on ? "on" : "off", found: r.found });
}

export async function PUT() {
  return set(true);
}

export async function DELETE() {
  return set(false);
}
