import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { errFields } from "@/lib/errors";
import { favoritesIndexed, historyGenres, ratingsIndexed } from "@/lib/appview/readers";
import { upstreamError } from "@/lib/apiErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/history/genres — the genres of the caller's logged shows, most
// shows first, with counts: the choices of /history's genre filter. One query
// of the appview's show_genres (src/lib/appview/showMetaStore.ts), after a
// bounded, one-time fill of shows it doesn't hold yet (src/lib/showMetaFill.ts).
export const GET = withAuth(async (agent) => {
  try {
    const r = (await historyGenres(agent.did)) ?? { genres: [], names: {} };
    // `ratings`: whether the sheet may offer the Rating filter (the index holds them).
    return NextResponse.json({ ...r, ratings: ratingsIndexed(agent.did), favorites: favoritesIndexed(agent.did) }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("[history] genres failed", errFields(err));
    return upstreamError(err);
  }
});
