import { NextResponse, type NextRequest } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import { isValidShowsCursor } from "@/lib/historyShows";
import { historyShowsPage } from "@/lib/appview/readers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/history/shows?cursor=<opaque> — a page of /history's Shows view:
// every show the account has watched, newest watch first, with lifetime stats.
// From the appview index when it's ready for the account (0 PDS requests,
// cold or warm), else the per-account in-memory watch index (0 PDS warm; the
// one full diary scan that builds it when cold). Plus one cached TMDB show
// detail per show on the page. Through resolveRouting, so
// a spaces account whose diary space can't be confirmed gets an error, never
// its public repo.
export async function GET(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const cursor = request.nextUrl.searchParams.get("cursor") ?? undefined;
  if (cursor !== undefined && !isValidShowsCursor(cursor)) {
    return NextResponse.json({ error: "Bad cursor" }, { status: 400 });
  }

  try {
    const routing = await resolveRouting(agent, await getSession());
    const page = await historyShowsPage(agent as typeof agent & { did: string }, routing, cursor);
    return NextResponse.json(page, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    console.error("[history] shows page failed", { did: agent.did, ...errFields(err) });
    const message = err instanceof Error ? err.message : "Failed to load shows";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
