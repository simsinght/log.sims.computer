import { NextRequest, NextResponse } from "next/server";
import { apiUnauthorized } from "@/lib/requireAuth";
import { isConfigured, search, searchPeople, TmdbError } from "@/lib/tmdb";
import { upstreamError } from "@/lib/apiErrors";

export async function GET(request: NextRequest) {
  // Signed-in only (middleware gates first): not an open TMDB proxy.
  const denied = await apiUnauthorized();
  if (denied) return denied;
  if (!isConfigured()) {
    return NextResponse.json(
      { error: "TMDB_API_KEY not configured" },
      { status: 503 },
    );
  }

  const { searchParams } = new URL(request.url);
  const query = searchParams.get("q") ?? "";
  // `type=person`: the search's Cast & crew scope (TMDB /search/person).
  // Anything else is the TV show search. Same auth, same guest allowance.
  const people = searchParams.get("type") === "person";

  try {
    const results = people ? await searchPeople(query) : await search(query, "tv");
    return NextResponse.json({ results });
  } catch (err) {
    if (err instanceof TmdbError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    return upstreamError(err, { message: "TMDB request failed" });
  }
}
