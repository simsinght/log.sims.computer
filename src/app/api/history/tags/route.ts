import { NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import { historyTags } from "@/lib/appview/readers";
import { upstreamError } from "@/lib/apiErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/history/tags — the tags the caller has used on TV episode logs,
// most used first, with counts: the choices of /history's tag filter. From
// the same watches the filters match over (readers.historyFilterWatches: the
// appview index when ready, 0 PDS requests; else the in-memory watch index).
// Unlike GET /api/tags (the log sheet's suggestions: tags of the newest 100
// logs), this counts the whole history.
export async function GET() {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  try {
    const routing = await resolveRouting(agent, await getSession());
    const tags = await historyTags(
      agent as typeof agent & { did: string },
      routing
    );
    return NextResponse.json(
      { tags },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (err) {
    console.error("[history] tags failed", {
      did: agent.did,
      ...errFields(err),
    });
    return upstreamError(err);
  }
}
