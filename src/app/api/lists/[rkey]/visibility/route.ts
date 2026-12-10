import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { isListRkey, moveState, setListHome } from "@/lib/atproto/lists";
import { listError } from "@/lib/listsApi";
import { parseListHome } from "@/lib/listHomes";
import { getSession } from "@/lib/session";

export const runtime = "nodejs";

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
export async function POST(request: NextRequest, { params }: { params: Promise<{ rkey: string }> }) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const { rkey } = await params;
  let body: { visibility?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const home = parseListHome(body.visibility);
  if (!home.ok || !home.value) return NextResponse.json({ error: "Invalid visibility" }, { status: 400 });
  try {
    return NextResponse.json(await setListHome(agent, agent.did, rkey, home.value, await getSession()));
  } catch (err) {
    return listError(err);
  }
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ rkey: string }> }) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const { rkey } = await params;
  if (!isListRkey(rkey)) return NextResponse.json({ error: "No such list." }, { status: 404 });
  return NextResponse.json(moveState(agent.did, rkey));
}
