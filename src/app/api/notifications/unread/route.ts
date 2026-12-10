import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { hasUnreadNotifications } from "@/lib/notifications/server";

export const runtime = "nodejs";

/** GET: { unread } — is anything newer than the last visit to /notifications (the bell's dot). One local query. */
export const GET = withAuth(async (agent) =>
  NextResponse.json({ unread: hasUnreadNotifications(agent.did) }, { headers: { "Cache-Control": "no-store" } }),
);
