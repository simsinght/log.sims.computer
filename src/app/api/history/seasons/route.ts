import { NextResponse, type NextRequest } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import { isValidSeasonsCursor } from "@/lib/historySeasons";
import { historySeasonsPage } from "@/lib/appview/readers";
import { upstreamError } from "@/lib/apiErrors";
import { parseHistoryFilter } from "@/lib/historyFilter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/history/seasons?cursor=<opaque> — a page of /history's Seasons
// view: one row per (show, season) the account has watched episodes of,
// newest watch first, with that season's stats. Same paths as the Shows
// endpoint (appview index when ready, else the in-memory watch index), plus
// one cached TMDB show detail per distinct show and one cached season listing
// per row. Through resolveRouting, so a spaces account whose diary space
// can't be confirmed gets an error, never its public repo.
// With ?q=&tag=&binge= (src/lib/historyFilter.ts) only the rows with a
// matching log, matched over the whole history (src/lib/historySearch.ts).
export async function GET(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const cursor = request.nextUrl.searchParams.get("cursor") ?? undefined;
  if (cursor !== undefined && !isValidSeasonsCursor(cursor)) {
    return NextResponse.json({ error: "Bad cursor" }, { status: 400 });
  }

  const filter = parseHistoryFilter(request.nextUrl.searchParams);

  try {
    const routing = await resolveRouting(agent, await getSession());
    const page = await historySeasonsPage(agent as typeof agent & { did: string }, routing, cursor, filter);
    return NextResponse.json(page, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    console.error("[history] seasons page failed", { did: agent.did, ...errFields(err) });
    return upstreamError(err);
  }
}
