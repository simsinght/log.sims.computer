import { NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import { movieRecordCounts } from "@/lib/appview/readers";
import { upstreamError } from "@/lib/apiErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/import/movies -> { logs, shelfItems, watchlistItems, lists }: the
 * signed-in account's movie records, as POST /api/import/movies/remove would
 * remove them (src/lib/import/movieRemoval.ts): movie diary logs, movie items
 * in its "watched_movies" / "movie_watchlist" lists, and those lists when
 * nothing else is in them. From the appview index when it is ready for the
 * account, else the PDS.
 */
export async function GET() {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  try {
    const routing = await resolveRouting(agent, await getSession());
    const counts = await movieRecordCounts(agent as typeof agent & { did: string }, routing);
    return NextResponse.json(counts, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("[import/movies] count failed", { did: agent.did, ...errFields(err) });
    return upstreamError(err);
  }
}
