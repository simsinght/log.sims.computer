import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { markNotificationsSeen } from "@/lib/notifications/server";

export const runtime = "nodejs";

/** POST: everything up to now is seen (the home's dot goes). Answers { seen: true }. */
export const POST = withAuth(async (agent) => {
  markNotificationsSeen(agent.did);
  return NextResponse.json({ seen: true });
});
