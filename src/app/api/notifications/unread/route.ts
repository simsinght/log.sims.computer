import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { hasUnreadNotifications, notificationsStamp } from "@/lib/notifications/server";

export const runtime = "nodejs";

/**
 * GET: { unread, stamp, at } — is anything newer than the last visit to
 * /notifications (the bell's dot), and a number that moves whenever the
 * viewer's notifications change (the home refreshes when it is newer than
 * the one it rendered with: src/components/HomeFreshness.tsx), and when
 * (server ms). Two local indexed queries, the same request as before.
 */
export const GET = withAuth(async (agent) =>
  NextResponse.json(
    { unread: hasUnreadNotifications(agent.did), stamp: notificationsStamp(agent.did), at: Date.now() },
    { headers: { "Cache-Control": "no-store" } },
  ),
);
