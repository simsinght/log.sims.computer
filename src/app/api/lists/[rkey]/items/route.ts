import { NextResponse } from "next/server";
import { addShowToList, ListError, removeShowFromList } from "@/lib/atproto/lists";
import { errorJson, errorResponse, parseTmdbId, readJsonObject, trimmedString, withAuth } from "@/lib/route";

export const runtime = "nodejs";

type Params = { params: Promise<{ rkey: string }> };

/**
 * A custom list's shows: POST { tmdbId, title } adds one (idempotent),
 * DELETE ?tmdbId= takes it off.
 */
export const POST = withAuth<Params>(async (agent, request, { params }) => {
  const { rkey } = await params;
  const body = await readJsonObject<{ tmdbId?: unknown; title?: unknown }>(request);
  if (body instanceof Response) return body;
  const tmdbId = parseTmdbId(body.tmdbId);
  if (tmdbId === null) return errorJson("Invalid tmdbId");
  const title = trimmedString(body.title);
  try {
    return NextResponse.json(await addShowToList(agent, agent.did, rkey, { tmdbId, title }));
  } catch (err) {
    return errorResponse(err, [ListError]);
  }
});

export const DELETE = withAuth<Params>(async (agent, request, { params }) => {
  const { rkey } = await params;
  const tmdbId = parseTmdbId(request.nextUrl.searchParams.get("tmdbId"));
  if (tmdbId === null) return errorJson("Invalid tmdbId");
  try {
    return NextResponse.json(await removeShowFromList(agent, agent.did, rkey, tmdbId));
  } catch (err) {
    return errorResponse(err, [ListError]);
  }
});
