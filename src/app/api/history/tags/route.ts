import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/errors";
import { historyTags } from "@/lib/appview/readers";
import { upstreamError } from "@/lib/apiErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/history/tags — the tags the caller has used on TV episode logs,
// most used first, with counts: the choices of /history's tag filter. From
// the same watches the filters match over (readers.historyFilterWatches: the
// appview index when ready, 0 PDS requests; else the in-memory watch index).
// GET /api/tags (the log sheet's suggestions) lists the same tags, most
// recently used first (readers.ownTags; the importer's tag in neither).
export const GET = withAuth(async (agent) => {
  try {
    const routing = await resolveRouting(agent, await getSession());
    const tags = await historyTags(agent, routing);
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
});
