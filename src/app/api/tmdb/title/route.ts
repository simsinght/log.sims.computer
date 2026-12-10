import { NextRequest, NextResponse } from "next/server";
import { apiUnauthorized } from "@/lib/requireAuth";
import { getTitle, isConfigured, TmdbError } from "@/lib/tmdb";
import { errorJson, errorResponse } from "@/lib/route";

export async function GET(request: NextRequest) {
  // Signed-in only (middleware gates first): not an open TMDB proxy.
  const denied = await apiUnauthorized();
  if (denied) return denied;
  if (!isConfigured()) return errorJson("TMDB_API_KEY not configured", 503);

  const { searchParams } = new URL(request.url);
  const type = searchParams.get("type");
  const id = Number(searchParams.get("id"));

  if (type !== "movie" && type !== "tv") {
    return errorJson("Invalid type");
  }
  if (!Number.isInteger(id) || id <= 0) {
    return errorJson("Invalid id");
  }

  try {
    const title = await getTitle(type, id);
    return NextResponse.json(title);
  } catch (err) {
    return errorResponse(err, [TmdbError], { message: "TMDB request failed" });
  }
}
