import { NextResponse } from "next/server";
import { isListRkey, ListError, moveState, setListHome } from "@/lib/atproto/lists";
import { errorJson, errorResponse, readJsonObject, withAuth } from "@/lib/route";
import { parseListHome } from "@/lib/listHomes";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";

type Params = { params: Promise<{ rkey: string }> };

/**
 * Who can see one custom list (src/lib/listHomes.ts).
 *
 * POST { visibility: "public" | "friends" | "private" } moves the list to
 * that home (src/lib/atproto/listMove.ts): answers once the move is done,
 * or after a few seconds with `state: "running"` and its progress (it
 * carries on; poll GET). A home this sign-in can't use is refused with 409
 * (`reauth: "lists"` when a new sign-in would help) and nothing moves; the
 * list is never made public instead.
 *
 * GET: where a move of this list stands ({ state, progress, error, to }).
 */
export const POST = withAuth<Params>(async (agent, request, { params }) => {
  const { rkey } = await params;
  const body = await readJsonObject<{ visibility?: unknown }>(request);
  if (body instanceof Response) return body;
  const home = parseListHome(body.visibility);
  if (!home.ok || !home.value) return errorJson("Invalid visibility");
  try {
    return NextResponse.json(await setListHome(agent, agent.did, rkey, home.value, await getSession()));
  } catch (err) {
    return errorResponse(err, [ListError]);
  }
});

export const GET = withAuth<Params>(async (agent, _request, { params }) => {
  const { rkey } = await params;
  if (!isListRkey(rkey)) return errorJson("No such list.", 404);
  return NextResponse.json(moveState(agent.did, rkey));
});
