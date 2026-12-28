import { NextResponse, type NextRequest } from "next/server";
import { apiUnauthorized } from "@/lib/requireAuth";
import { getSession } from "@/lib/session";
import { getStore } from "@/lib/appview/service";
import { membersDirectoryWithin } from "@/lib/friends/server";
import { MEMBERS, toMemberResult, type MemberResult } from "@/lib/members";
import { memberQuery } from "@/lib/searchScope";
import { searchShowsCached } from "@/lib/showSearch";
import { createTokenBuckets } from "@/lib/tiers/bucket";
import { singleton } from "@/lib/singleton";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { isConfigured, isSlowDown } from "@/lib/tmdb";
import { errorJson } from "@/lib/route";

export const runtime = "nodejs";

/**
 * The search page's one request per settled query: GET ?q= (&people=1 for
 * the "People named …" row) → shows, TMDB people when the query reads as a
 * name, near misses for a typo (src/lib/showSearch.ts, cached 10 minutes per
 * query for everyone), and tvlog members matching the query (the local
 * directory, this viewer's relations; never cached across viewers).
 *
 * Signed-in only (not an open TMDB proxy). A guest's TMDB lookups spend
 * their allowance as before (429 with SLOW_DOWN_MESSAGE); members share the
 * Members scope's per-session bucket and are just left out when it is empty.
 * Never logs the query.
 */
function memberBuckets() {
  return singleton("__tvlogMembersSearch", () =>
    createTokenBuckets({ capacity: MEMBERS.perMinute, perMinute: MEMBERS.perMinute }),
  );
}

async function members(viewer: string, q: string): Promise<MemberResult[]> {
  const mq = memberQuery(q);
  const store = getStore();
  if (!mq || mq.length < 2 || !store || !memberBuckets().take(viewer)) return [];
  try {
    await membersDirectoryWithin();
    return store.memberSearch(viewer, mq, 3).map(toMemberResult);
  } catch {
    return [];
  }
}

export async function GET(request: NextRequest) {
  const denied = await apiUnauthorized();
  if (denied) return denied;
  if (!isConfigured()) return errorJson("TMDB_API_KEY not configured", 503);
  const viewer = (await getSession()).did as string;

  const p = request.nextUrl.searchParams;
  const q = (p.get("q") ?? "").trim().slice(0, 100);
  if (!q) return errorJson("Missing q");
  const [answer, found] = await Promise.allSettled([
    searchShowsCached(q, { people: p.get("people") === "1" }),
    members(viewer, q),
  ]);
  if (answer.status === "rejected") {
    if (isSlowDown(answer.reason)) return NextResponse.json({ error: SLOW_DOWN_MESSAGE }, { status: 429 });
    return errorJson("Search failed", 503);
  }
  return NextResponse.json(
    { ...answer.value, members: found.status === "fulfilled" ? found.value : [] },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
