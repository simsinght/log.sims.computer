import { NextResponse } from "next/server";
import { authedAgentOrResponse, errorJson } from "@/lib/route";
import { debugRoutesEnabled } from "@/lib/debugRoutes";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { watching } from "@/lib/appview/readers";
import { getTrendingTv } from "@/lib/tmdb";
import { activityRowShows, trendingWithin } from "@/lib/discover";
import { discoverRowDetailed, forgetDiscoverRow } from "@/lib/discoverServer";
import { friendsRowFor } from "@/lib/friends/server";

export const runtime = "nodejs";

/**
 * GET (debug routes only): the signed-in viewer's Discover row with each
 * item's source and how many of the people they follow are on it, how it was made (mode, ms, lookups asked and
 * past the budget). ?fresh=1 recomposes instead of reading the cached row.
 */
export async function GET(request: Request) {
  if (!debugRoutesEnabled()) return errorJson("Not found", 404);
  const agent = await authedAgentOrResponse();
  if (agent instanceof Response) return agent;
  const session = await getSession();
  if (new URL(request.url).searchParams.get("fresh") === "1") forgetDiscoverRow(agent.did);
  const routing = await resolveRouting(agent, session);
  const [w, activityRow] = await Promise.all([watching(agent, routing), friendsRowFor(agent.did)]);
  const activity = activityRowShows(activityRow);
  const r = await discoverRowDetailed({
    did: agent.did,
    handle: session.handle,
    routing,
    known: w.knownTmdbIds ?? [],
    onGrid: w.shows.map((s) => s.tmdbId),
    activity,
    trending: trendingWithin(getTrendingTv()),
  });
  return NextResponse.json({
    mode: r.mode,
    ms: Math.round(r.ms),
    lookups: r.lookups,
    activityCards: activityRow.length,
    activityShows: activity,
    items: r.items.map((i) => ({ tmdbId: i.tmdbId, title: i.title, source: i.source, people: i.people.length })),
  });
}
