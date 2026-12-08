import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { addShowToList, removeShowFromList } from "@/lib/atproto/lists";
import { listError, parseTmdbId } from "@/lib/listsApi";

export const runtime = "nodejs";

/**
 * A custom list's shows: POST { tmdbId, title } adds one (idempotent),
 * DELETE ?tmdbId= takes it off.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ rkey: string }> }) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const { rkey } = await params;
  let body: { tmdbId?: unknown; title?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const tmdbId = parseTmdbId(body.tmdbId);
  if (tmdbId === null) return NextResponse.json({ error: "Invalid tmdbId" }, { status: 400 });
  const title = typeof body.title === "string" ? body.title.trim() : "";
  try {
    return NextResponse.json(await addShowToList(agent, agent.did, rkey, { tmdbId, title }));
  } catch (err) {
    return listError(err);
  }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ rkey: string }> }) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const { rkey } = await params;
  const tmdbId = parseTmdbId(request.nextUrl.searchParams.get("tmdbId"));
  if (tmdbId === null) return NextResponse.json({ error: "Invalid tmdbId" }, { status: 400 });
  try {
    return NextResponse.json(await removeShowFromList(agent, agent.did, rkey, tmdbId));
  } catch (err) {
    return listError(err);
  }
}
