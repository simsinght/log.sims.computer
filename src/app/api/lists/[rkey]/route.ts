import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { deleteList, renameList } from "@/lib/atproto/lists";
import { listError } from "@/lib/listsApi";

export const runtime = "nodejs";

/** One custom list: PATCH { name } renames it; DELETE removes it and its items. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ rkey: string }> }) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const { rkey } = await params;
  let body: { name?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  try {
    return NextResponse.json(await renameList(agent, agent.did, rkey, body.name));
  } catch (err) {
    return listError(err);
  }
}

export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ rkey: string }> }) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const { rkey } = await params;
  try {
    return NextResponse.json({ deleted: true, ...(await deleteList(agent, agent.did, rkey)) });
  } catch (err) {
    return listError(err);
  }
}
