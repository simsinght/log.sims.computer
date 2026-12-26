import { NextResponse } from "next/server";
import { errorJson, parseTmdbId, readJsonObject, withAuth, type AuthedAgent } from "@/lib/route";
import { setNextUpBumped } from "@/lib/atproto/records";
import { upstreamError } from "@/lib/apiErrors";
import { count } from "@/lib/metrics/counters";

export const runtime = "nodejs";

/**
 * "Bump next" (POST { tmdbId }) and its undo (DELETE ?tmdbId=): sets or
 * drops `nextUpBumpedAt` on a watchlist show's shelf item (at.stim.tv.listItem,
 * records.ts setNextUpBumped), so Next up offers it first once it has an
 * aired episode. Bumping also drops `nextUpHiddenAt`. Nothing else changes.
 * 404 when the show isn't on the watchlist (only a watchlist show is bumped).
 */
async function set(agent: AuthedAgent, tmdbId: number, bumped: boolean) {
  try {
    const { found, changed } = await setNextUpBumped(agent, agent.did, tmdbId, bumped);
    if (!found) return errorJson("Not on your watchlist", 404);
    if (changed) count(bumped ? "nextUp.bumped" : "nextUp.unbumped");
    return NextResponse.json({ bumped });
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
