import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { activityFor } from "@/lib/friends/server";
import { activityFriendNotes } from "@/lib/activityNotes";

export const runtime = "nodejs";

/** GET ?cursor=: the next page of /activity ({ items, cursor? }). */
export const GET = withAuth(async (agent, request) => {
  const raw = request.nextUrl.searchParams.get("cursor");
  const cursor = raw && raw.length <= 400 ? raw : null;
  const page = await activityFor(agent.did, cursor, { friendNotes: await activityFriendNotes(agent) });
  return NextResponse.json({ items: page.items, ...(page.next ? { cursor: page.next } : {}) });
});
