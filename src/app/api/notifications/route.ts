import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { notificationsFor } from "@/lib/notifications/server";

export const runtime = "nodejs";

/**
 * GET ?cursor=: a page of the caller's notifications, newest first
 * ({ items, cursor? }; each item says whether it is unread). Reading does
 * not mark anything seen: POST /api/notifications/seen does.
 */
export const GET = withAuth(async (agent, request) => {
  const raw = request.nextUrl.searchParams.get("cursor");
  const cursor = raw && raw.length <= 900 ? raw : null;
  const page = await notificationsFor(agent.did, cursor);
  return NextResponse.json(
    { items: page.items, ...(page.next ? { cursor: page.next } : {}) },
    { headers: { "Cache-Control": "no-store" } },
  );
});
