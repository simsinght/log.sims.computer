import { NextResponse } from "next/server";
import { errorJson, parseTmdbId, readJsonObject, withAuth, type AuthedAgent } from "@/lib/route";
import { setNextUpHidden } from "@/lib/atproto/records";
import { upstreamError } from "@/lib/apiErrors";
import { count } from "@/lib/metrics/counters";

export const runtime = "nodejs";

/**
 * The home's "Remove from Next up" (POST { tmdbId }) and its Undo (DELETE
 * ?tmdbId=): sets or drops `nextUpHiddenAt` on the show's shelf item
 * (at.stim.tv.listItem, records.ts setNextUpHidden). Nothing else changes:
 * no episode is unwatched, no log deleted, the show stays on its shelf.
 * 404 when the show has no shelf item (nothing to hide).
 */
async function set(agent: AuthedAgent, tmdbId: number, hidden: boolean) {
  try {
    const { found, changed } = await setNextUpHidden(agent, agent.did, tmdbId, hidden);
    if (!found) return errorJson("Not in Next up", 404);
    if (changed) count(hidden ? "nextUp.removed" : "nextUp.restored");
    return NextResponse.json({ hidden });
  } catch (err) {
    return upstreamError(err);
  }
}

export const POST = withAuth(async (agent, request) => {
  const body = await readJsonObject<{ tmdbId?: unknown }>(request);
  if (body instanceof Response) return body;
  const tmdbId = parseTmdbId(body.tmdbId);
  if (tmdbId === null) return errorJson("Invalid tmdbId");
  return set(agent, tmdbId, true);
});

export const DELETE = withAuth(async (agent, request) => {
  const tmdbId = parseTmdbId(request.nextUrl.searchParams.get("tmdbId"));
  if (tmdbId === null) return errorJson("Invalid tmdbId");
  return set(agent, tmdbId, false);
});
