import { NextResponse } from "next/server";
import { errorJson, readJsonObject, withAuth } from "@/lib/route";
import { dismissSuggestion } from "@/lib/friends/server";

export const runtime = "nodejs";

/** POST { did }: hides that person from the viewer's "People you know" for good (appview only). */
export const POST = withAuth(async (agent, request) => {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const did = body.did;
  if (typeof did !== "string" || did === agent.did || !dismissSuggestion(agent.did, did)) {
    return errorJson("Invalid did");
  }
  return NextResponse.json({ dismissed: true });
});
