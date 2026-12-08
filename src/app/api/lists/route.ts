import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { upstreamError } from "@/lib/apiErrors";
import { addShowToList, createList } from "@/lib/atproto/lists";
import { listError, parseTmdbId } from "@/lib/listsApi";
import { customLists, listMemberships } from "@/lib/appview/readers";

export const runtime = "nodejs";

/**
 * Custom lists (src/lib/lists.ts). GET: the signed-in account's lists; with
 * ?tmdbId=, each list and whether that show is on it (the add-to-list sheet).
 * POST { name, tmdbId?, title? }: creates a list, and puts the show on it
 * when one is given ("New list" from a show page).
 */
export async function GET(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const caller = agent as typeof agent & { did: string };
  const raw = request.nextUrl.searchParams.get("tmdbId");
  try {
    if (raw !== null) {
      const tmdbId = parseTmdbId(raw);
      if (tmdbId === null) return NextResponse.json({ error: "Invalid tmdbId" }, { status: 400 });
      return NextResponse.json({ lists: await listMemberships(caller, tmdbId) });
    }
    return NextResponse.json({ lists: await customLists(caller) });
  } catch (err) {
    return upstreamError(err);
  }
}

export async function POST(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  let body: { name?: unknown; tmdbId?: unknown; title?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const tmdbId = body.tmdbId === undefined ? null : parseTmdbId(body.tmdbId);
  if (body.tmdbId !== undefined && tmdbId === null) {
    return NextResponse.json({ error: "Invalid tmdbId" }, { status: 400 });
  }
  const title = typeof body.title === "string" ? body.title.trim() : "";
  try {
    const list = await createList(agent, agent.did, body.name);
    let added = false;
    if (tmdbId !== null) {
      ({ added } = await addShowToList(agent, agent.did, list.rkey, { tmdbId, title }));
    }
    return NextResponse.json({ list: { rkey: list.rkey, name: list.name }, added });
  } catch (err) {
    return listError(err);
  }
}
