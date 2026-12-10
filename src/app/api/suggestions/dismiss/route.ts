import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { dismissSuggestion } from "@/lib/friends/server";

export const runtime = "nodejs";

/** POST { did }: hides that person from the viewer's "People you know" for good (appview only). */
export async function POST(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const did = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as { did?: unknown }).did : undefined;
  if (typeof did !== "string" || did === agent.did || !dismissSuggestion(agent.did, did)) {
    return NextResponse.json({ error: "Invalid did" }, { status: 400 });
  }
  return NextResponse.json({ dismissed: true });
}
