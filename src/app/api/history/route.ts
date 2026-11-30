import { NextResponse, type NextRequest } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import { getHistoryPage } from "@/lib/history";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/history?cursor=<listRecords cursor> — the next page of /history:
// ONE diary listRecords request plus TMDB lookups for that page only. The
// cursor is the PDS's opaque listRecords cursor, passed straight back to it.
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

  try {
    const routing = await resolveRouting(agent, await getSession());
    const page = await getHistoryPage(agent, agent.did, routing.diary, cursor);
    return NextResponse.json(page, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (err) {
    console.error("[history] page failed", { did: agent.did, ...errFields(err) });
    const message = err instanceof Error ? err.message : "Failed to load history";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
