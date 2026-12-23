import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { personHistoryPage } from "@/lib/social/person";
import { NO_STORE, personDidFor } from "@/lib/social/personRoute";
import { isFilterActive, parseHistoryFilter } from "@/lib/historyFilter";
import { isValidFilteredCursor } from "@/lib/historySearch";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/profile/<actor>/history?cursor=<cursor>[&q=&tag=&binge=] — the
// next Episodes page of someone else's public history
// (/profile/<actor>/history; src/lib/social/person.ts personHistoryPage).
// Signed-in viewers, as the page. "ix:…" continues an index walk, a
// search/filter's cursor is "<ms>:<rkey>" (the index only), anything else is
// their PDS's listRecords cursor. Public logs and public notes only.
export const GET = withAuth<{ params: Promise<{ actor: string }> }>(async (_agent, request, { params }) => {
  const cursor = request.nextUrl.searchParams.get("cursor") ?? undefined;
  if (cursor !== undefined && (cursor.length === 0 || cursor.length > 512)) {
    return errorJson("Bad cursor");
  }
  const filter = parseHistoryFilter(request.nextUrl.searchParams);
  if (cursor !== undefined && isFilterActive(filter) && !isValidFilteredCursor(cursor)) {
    return errorJson("Bad cursor");
  }
  const did = await personDidFor(params);
  if (typeof did !== "string") return did;
  const r = await personHistoryPage(did, cursor, filter);
  if (!r.ok) {
    return r.reason === "slow-down" ? errorJson(SLOW_DOWN_MESSAGE, 429) : errorJson("Unavailable", 503);
  }
  return NextResponse.json(r.page, NO_STORE);
});
