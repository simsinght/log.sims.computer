import { NextResponse } from "next/server";
import { errorJson, readJsonObject, withAuth } from "@/lib/route";
import { dismissDiscover } from "@/lib/discoverServer";

export const runtime = "nodejs";

/** POST { tmdbId }: hide that show from the viewer's home Discover row for good (appview only, never a record). */
export const POST = withAuth(async (agent, request) => {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const id = body.tmdbId;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0 || !dismissDiscover(agent.did, id)) {
    return errorJson("Invalid tmdbId");
  }
  return NextResponse.json({ dismissed: true });
});
