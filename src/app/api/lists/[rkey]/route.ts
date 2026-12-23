import { NextResponse } from "next/server";
import { deleteList, ListError, renameList } from "@/lib/atproto/lists";
import { errorResponse, readJsonObject, withAuth } from "@/lib/route";

export const runtime = "nodejs";

type Params = { params: Promise<{ rkey: string }> };

/** One custom list: PATCH { name } renames it; DELETE removes it and its items. */
export const PATCH = withAuth<Params>(async (agent, request, { params }) => {
  const { rkey } = await params;
  const body = await readJsonObject<{ name?: unknown }>(request);
  if (body instanceof Response) return body;
  try {
    return NextResponse.json(await renameList(agent, agent.did, rkey, body.name));
  } catch (err) {
    return errorResponse(err, [ListError]);
  }
});

export const DELETE = withAuth<Params>(async (agent, _request, { params }) => {
  const { rkey } = await params;
  try {
    return NextResponse.json({ deleted: true, ...(await deleteList(agent, agent.did, rkey)) });
  } catch (err) {
    return errorResponse(err, [ListError]);
  }
});
