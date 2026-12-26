import { NextResponse } from "next/server";
import { errorJson, readJsonObject, withAuth } from "@/lib/route";
import { dismissDiscover, dismissDiscoverSeason } from "@/lib/discoverServer";

export const runtime = "nodejs";

/**
 * POST { tmdbId }: hide that show from the viewer's home Discover row for
 * good ("Not interested"). POST { tmdbId, season }: hide only that season's
 * card (the wide season card's Dismiss); a later season shows again. Appview
 * only, never a record.
 */
export const POST = withAuth(async (agent, request) => {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const id = body.tmdbId;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return errorJson("Invalid tmdbId");
  if (body.season !== undefined) {
    const season = body.season;
    if (typeof season !== "number" || !Number.isInteger(season) || season < 1 || !dismissDiscoverSeason(agent.did, id, season)) {
      return errorJson("Invalid season");
    }
    return NextResponse.json({ dismissed: true, season });
  }
  if (!dismissDiscover(agent.did, id)) return errorJson("Invalid tmdbId");
  return NextResponse.json({ dismissed: true });
});
