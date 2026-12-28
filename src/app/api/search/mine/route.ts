import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { searchShowStates } from "@/lib/appview/readers";

export const runtime = "nodejs";

/**
 * Search's per-open context: the viewer's relation to every show they have
 * one with (src/lib/appview/readers.ts searchShowStates; index only), so a
 * result row can say Watching / Watched / on the watchlist. One request when
 * search opens, kept in memory by the page; no titles (the rows have them).
 */
export const GET = withAuth(async (agent) => {
  try {
    const routing = await resolveRouting(agent, await getSession());
    return NextResponse.json({ mine: searchShowStates(agent.did as string, routing) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ mine: [] }, { headers: { "Cache-Control": "private, no-store" } });
  }
});
