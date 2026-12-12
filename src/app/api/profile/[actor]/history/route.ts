import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { parseActor, resolveActor } from "@/lib/social/actor";
import { personHistoryPage } from "@/lib/social/person";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/profile/<actor>/history?cursor=<cursor> — the next page of
// someone else's public watch history (/profile/<actor>/history's "Load
// more"; src/lib/social/person.ts personHistoryPage). Signed-in viewers, as
// the page. "ix:…" continues an index walk; anything else is their PDS's
// listRecords cursor.
export const GET = withAuth<{ params: Promise<{ actor: string }> }>(async (_agent, request, { params }) => {
  const cursor = request.nextUrl.searchParams.get("cursor") ?? undefined;
  if (cursor !== undefined && (cursor.length === 0 || cursor.length > 512)) {
    return errorJson("Bad cursor");
  }
  const input = parseActor((await params).actor);
  if (!input) return errorJson("Not found", 404);
  let did: string;
  try {
    const actor = await resolveActor(input);
    if (!actor) return errorJson("Not found", 404);
    did = actor.did;
  } catch {
    return errorJson("Lookup failed", 502);
  }
  const r = await personHistoryPage(did, cursor);
  if (!r.ok) {
    return r.reason === "slow-down" ? errorJson(SLOW_DOWN_MESSAGE, 429) : errorJson("Unavailable", 502);
  }
  return NextResponse.json(r.page, { headers: { "Cache-Control": "private, no-store" } });
});
