import { NextResponse, type NextRequest } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import { historyPage } from "@/lib/appview/readers";
import { upstreamError } from "@/lib/apiErrors";
import { isFilterActive, parseHistoryFilter } from "@/lib/historyFilter";
import { isValidFilteredCursor } from "@/lib/historySearch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/history?cursor=<cursor>[&q=&tag=&binge=] — the next page of /history plus TMDB
// lookups for that page only. The cursor names the path that served page 1:
// "ix:…" is an appview keyset position (true watched order, no PDS request);
// anything else is the PDS's opaque listRecords cursor, passed straight back
// to it (ONE diary listRecords request).
// With a search or filter (src/lib/historyFilter.ts) the page is of the
// matching logs only, matched over the whole history (src/lib/historySearch.ts),
// and the cursor is that walk's "<ms>:<rkey>".
// Routing goes through resolveRouting, so an allowlisted spaces account whose
// diary space can't be confirmed gets an error, never its public repo.
export async function GET(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const cursor = request.nextUrl.searchParams.get("cursor") ?? undefined;
  if (cursor !== undefined && (cursor.length === 0 || cursor.length > 512)) {
    return NextResponse.json({ error: "Bad cursor" }, { status: 400 });
  }

  const filter = parseHistoryFilter(request.nextUrl.searchParams);
  if (cursor !== undefined && isFilterActive(filter) && !isValidFilteredCursor(cursor)) {
    return NextResponse.json({ error: "Bad cursor" }, { status: 400 });
  }

  try {
    const routing = await resolveRouting(agent, await getSession());
    const page = await historyPage(agent as typeof agent & { did: string }, routing, cursor, filter);
    return NextResponse.json(page, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    console.error("[history] page failed", { did: agent.did, ...errFields(err) });
    return upstreamError(err);
  }
}
