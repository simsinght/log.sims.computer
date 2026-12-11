import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { suggestedTags } from "@/lib/appview/readers";
import { upstreamError } from "@/lib/apiErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/tags — the log sheet's tag suggestions: the caller's own tags,
// most recently used first. The same tags as /history's tag filter (GET
// /api/history/tags), from the same source (readers.ownTags: the appview
// index when ready, else the in-memory watch index) and with the same
// exclusions (src/lib/tags.ts: the importer's tag); only the order differs.
export const GET = withAuth(async (agent) => {
  try {
    const routing = await resolveRouting(agent, await getSession());
    return NextResponse.json(
      { tags: await suggestedTags(agent, routing) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (err) {
    return upstreamError(err);
  }
});
