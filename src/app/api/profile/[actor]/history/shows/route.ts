import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { errFields } from "@/lib/errors";
import { isValidShowsCursor } from "@/lib/historyShows";
import { publicShowsPage, publicHistoryStore } from "@/lib/appview/readers";
import { NO_STORE, personDidFor } from "@/lib/social/personRoute";
import { parseHistoryFilter } from "@/lib/historyFilter";

import { withShowRatings } from "@/lib/historyRatings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/profile/<actor>/history/shows?cursor=…[&q=&tag=&binge=] — a page
// of someone else's Shows view, read-only: from the index only (their diary
// in their public repo, the index ready: readers.publicHistoryStore), with
// public notes only. An account the index can't answer for has no Shows
// view (their page shows the plain Episodes list): 404.
export const GET = withAuth<{ params: Promise<{ actor: string }> }>(async (_agent, request, { params }) => {
  const cursor = request.nextUrl.searchParams.get("cursor") ?? undefined;
  if (cursor !== undefined && !isValidShowsCursor(cursor)) return errorJson("Bad cursor");
  const filter = parseHistoryFilter(request.nextUrl.searchParams);
  const did = await personDidFor(params);
  if (typeof did !== "string") return did;
  const store = publicHistoryStore(did, cursor !== undefined);
  if (!store) return errorJson("Not available", 404);
  try {
    return NextResponse.json(withShowRatings(did, await publicShowsPage(store, did, cursor, filter)), NO_STORE);
  } catch (err) {
    console.error("[person] shows page failed", errFields(err));
    return errorJson("Unavailable", 503);
  }
});
