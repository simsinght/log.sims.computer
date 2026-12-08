import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { getStore } from "@/lib/appview/service";
import { membersDirectoryWithin } from "@/lib/friends/server";
import { count } from "@/lib/metrics/counters";
import { createTokenBuckets } from "@/lib/tiers/bucket";
import { MEMBERS, parseMemberQuery, toMemberResult } from "@/lib/members";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";

export const runtime = "nodejs";

/**
 * The search's Members scope: GET ?q= → { results: MemberResult[] }, tvlog
 * members only (src/lib/members.ts), from the local directory in one query
 * (store.memberSearch); with no `q`, the viewer's tvlog people
 * (store.memberSuggestions). No call to any outside service is made for the
 * answer: the directory's refresh (members' public profiles, their tvlog
 * names) may be started, and waited for briefly only while some member has
 * no profile at all yet (friends/server.ts membersDirectoryWithin).
 *
 * Signed-in only, a per-session token bucket, counts-only metrics. The query
 * is never logged or counted by content. With the index off: no results.
 */

const g = globalThis as unknown as { __tvlogMembersSearch?: ReturnType<typeof createTokenBuckets> };

function buckets() {
  return (g.__tvlogMembersSearch ??= createTokenBuckets({
    capacity: MEMBERS.perMinute,
    perMinute: MEMBERS.perMinute,
  }));
}

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  const session = await getSession();
  const viewer = session.did;
  if (!viewer) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const parsed = parseMemberQuery(request.nextUrl.searchParams.get("q"));
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  if (!buckets().take(viewer)) {
    count("members.refused");
    return NextResponse.json(
      { error: SLOW_DOWN_MESSAGE },
      { status: 429, headers: { "Retry-After": String(Math.ceil(buckets().retryAfterMs(viewer) / 1000)) } },
    );
  }

  const store = getStore();
  if (!store) return NextResponse.json({ results: [] }, { headers: NO_STORE });

  const v = parsed.value;
  count(v.suggest ? "members.suggestions" : "members.searches");
  try {
    if (!v.suggest) await membersDirectoryWithin();
    const rows = v.suggest ? store.memberSuggestions(viewer, MEMBERS.limit) : store.memberSearch(viewer, v.q, MEMBERS.limit);
    count("members.results", rows.length);
    return NextResponse.json({ results: rows.map(toMemberResult) }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ results: [] }, { headers: NO_STORE });
  }
}
