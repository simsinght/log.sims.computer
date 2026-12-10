import { NextRequest, NextResponse } from "next/server";
import { apiUnauthorized } from "@/lib/requireAuth";
import { getSeasonEpisodes, isConfigured, TmdbError } from "@/lib/tmdb";
import { errorJson, errorResponse } from "@/lib/route";

export async function GET(request: NextRequest) {
  // Signed-in only (middleware gates first): not an open TMDB proxy.
  const denied = await apiUnauthorized();
  if (denied) return denied;
  if (!isConfigured()) return errorJson("TMDB_API_KEY not configured", 503);

  const { searchParams } = new URL(request.url);
  const show = Number(searchParams.get("show"));
  const season = Number(searchParams.get("season"));

  if (!Number.isInteger(show) || show <= 0) {
    return errorJson("Invalid show");
  }
  if (!Number.isInteger(season) || season < 0) {
    return errorJson("Invalid season");
  }

  try {
    const episodes = await getSeasonEpisodes(show, season);
    return NextResponse.json({ episodes });
  } catch (err) {
    return errorResponse(err, [TmdbError], { message: "TMDB request failed" });
  }
}
