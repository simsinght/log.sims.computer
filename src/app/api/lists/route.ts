import { NextResponse } from "next/server";
import { upstreamError } from "@/lib/apiErrors";
import { addShowToList, createList, ListError } from "@/lib/atproto/lists";
import { errorJson, errorResponse, parseTmdbId, readJsonObject, trimmedString, withAuth } from "@/lib/route";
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
export const GET = withAuth(async (agent, request) => {
  const raw = request.nextUrl.searchParams.get("tmdbId");
  try {
    if (raw !== null) {
      const tmdbId = parseTmdbId(raw);
      if (tmdbId === null) return errorJson("Invalid tmdbId");
      const [lists, homes] = await Promise.all([listMemberships(agent, tmdbId), listHomeAccess(agent, await getSession())]);
      return NextResponse.json({ lists, homes });
    }
    const [lists, homes] = await Promise.all([customLists(agent), listHomeAccess(agent, await getSession())]);
    return NextResponse.json({ lists, homes });
  } catch (err) {
    return upstreamError(err);
  }
});

export const POST = withAuth(async (agent, request) => {
  const body = await readJsonObject<{ name?: unknown; visibility?: unknown; tmdbId?: unknown; title?: unknown }>(request);
  if (body instanceof Response) return body;
  const tmdbId = body.tmdbId === undefined ? null : parseTmdbId(body.tmdbId);
  if (body.tmdbId !== undefined && tmdbId === null) return errorJson("Invalid tmdbId");
  const title = trimmedString(body.title);
  const home = parseListHome(body.visibility);
  if (!home.ok) return errorJson("Invalid visibility");
  try {
    const list = await createList(agent, agent.did, body.name, home.value ?? "public", await getSession());
    let added = false;
    if (tmdbId !== null) {
      ({ added } = await addShowToList(agent, agent.did, list.rkey, { tmdbId, title }));
    }
    return NextResponse.json({ list: { rkey: list.rkey, name: list.name, home: list.home }, added });
  } catch (err) {
    return errorResponse(err, [ListError]);
  }
});
