import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { errFields } from "@/lib/errors";
import { publicHistoryStore, publicHistoryTags } from "@/lib/appview/readers";
import { NO_STORE, personDidFor } from "@/lib/social/personRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/profile/<actor>/history/tags — the tags on someone else's public
// TV episode logs, most used first: their history's tag filter choices.
// The index only (as the Shows/Seasons views); 404 when it can't answer.
export const GET = withAuth<{ params: Promise<{ actor: string }> }>(async (_agent, _request, { params }) => {
  const did = await personDidFor(params);
  if (typeof did !== "string") return did;
  const store = publicHistoryStore(did);
  if (!store) return errorJson("Not available", 404);
  try {
    return NextResponse.json({ tags: publicHistoryTags(store, did) }, NO_STORE);
  } catch (err) {
    console.error("[person] tags failed", errFields(err));
    return errorJson("Unavailable", 503);
  }
});
