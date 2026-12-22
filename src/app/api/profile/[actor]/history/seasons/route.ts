import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { errFields } from "@/lib/errors";
import { isValidSeasonsCursor } from "@/lib/historySeasons";
import { publicSeasonsPage, publicHistoryStore } from "@/lib/appview/readers";
import { NO_STORE, personDidFor } from "@/lib/social/personRoute";
import { parseHistoryFilter } from "@/lib/historyFilter";

import { withSeasonRatings } from "@/lib/historyRatings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/profile/<actor>/history/seasons?cursor=…[&q=&tag=&binge=] — a page
// of someone else's Seasons view, read-only: from the index only (their diary
// in their public repo, the index ready: readers.publicHistoryStore), with
// public notes only. An account the index can't answer for has no Seasons
// view (their page shows the plain Episodes list): 404.
export const GET = withAuth<{ params: Promise<{ actor: string }> }>(async (_agent, request, { params }) => {
  const cursor = request.nextUrl.searchParams.get("cursor") ?? undefined;
  if (cursor !== undefined && !isValidSeasonsCursor(cursor)) return errorJson("Bad cursor");
  const filter = parseHistoryFilter(request.nextUrl.searchParams);
  const did = await personDidFor(params);
  if (typeof did !== "string") return did;
  const store = publicHistoryStore(did, cursor !== undefined);
  if (!store) return errorJson("Not available", 404);
  try {
    return NextResponse.json(withSeasonRatings(did, await publicSeasonsPage(store, did, cursor, filter)), NO_STORE);
  } catch (err) {
    console.error("[person] seasons page failed", errFields(err));
    return errorJson("Unavailable", 502);
  }
});
