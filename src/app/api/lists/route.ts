import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { upstreamError } from "@/lib/apiErrors";
import { addShowToList, createList } from "@/lib/atproto/lists";
import { listError, parseTmdbId } from "@/lib/listsApi";
import { customLists, listMemberships } from "@/lib/appview/readers";
import { getSession } from "@/lib/session";
import { listHomeAccess } from "@/lib/ownLists";
import { parseListHome } from "@/lib/listHomes";

export const runtime = "nodejs";

/**
 * Custom lists (src/lib/lists.ts). GET: the signed-in account's lists in
 * every home (src/lib/listHomes.ts); with ?tmdbId=, each list and whether
 * that show is on it (the add-to-list sheet). `homes` says whether this
 * sign-in can keep a list Friends / Private ("ok"), could after signing in
 * again ("reauth"), or can't ("unavailable"): the visibility picker's
 * options.
 * POST { name, visibility?, tmdbId?, title? }: creates a list (public unless
 * `visibility` says otherwise; a home this sign-in can't use is refused
 * with 409, `reauth: "lists"` when a new sign-in would help, and nothing is
 * written), and puts the show on it when one is given ("New list" from a
 * show page).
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
      const [lists, homes] = await Promise.all([listMemberships(caller, tmdbId), listHomeAccess(caller, await getSession())]);
      return NextResponse.json({ lists, homes });
    }
    const [lists, homes] = await Promise.all([customLists(caller), listHomeAccess(caller, await getSession())]);
    return NextResponse.json({ lists, homes });
  } catch (err) {
    return upstreamError(err);
  }
}

export async function POST(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  let body: { name?: unknown; visibility?: unknown; tmdbId?: unknown; title?: unknown };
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
  const home = parseListHome(body.visibility);
  if (!home.ok) return NextResponse.json({ error: "Invalid visibility" }, { status: 400 });
  try {
    const list = await createList(agent, agent.did, body.name, home.value ?? "public", await getSession());
    let added = false;
    if (tmdbId !== null) {
      ({ added } = await addShowToList(agent, agent.did, list.rkey, { tmdbId, title }));
    }
    return NextResponse.json({ list: { rkey: list.rkey, name: list.name, home: list.home }, added });
  } catch (err) {
    return listError(err);
  }
}
