import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { errFields } from "@/lib/errors";
import { favoritesIndexed, historyGenres, publicHistoryStore, ratingsIndexed } from "@/lib/appview/readers";
import { NO_STORE, personDidFor } from "@/lib/social/personRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/profile/<actor>/history/genres — the genres of someone else's
// logged shows (their history's genre filter): the same index as yours,
// only when it holds them with a public diary (publicHistoryStore), else
// 404. Genres are TMDB's, about the shows; no PDS read.
export const GET = withAuth<{ params: Promise<{ actor: string }> }>(async (_agent, _request, { params }) => {
  const did = await personDidFor(params);
  if (typeof did !== "string") return did;
  if (!publicHistoryStore(did)) return errorJson("Not available", 404);
  try {
    // `ratings`: their ratings are in the index (else the sheet hides the Rating filter).
    return NextResponse.json({ ...((await historyGenres(did)) ?? { genres: [], names: {} }), ratings: ratingsIndexed(did), favorites: favoritesIndexed(did) }, NO_STORE);
  } catch (err) {
    console.error("[person] genres failed", errFields(err));
    return errorJson("Unavailable", 502);
  }
});
