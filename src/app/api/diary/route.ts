import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { buildDiary } from "@/lib/diary";
import { withPrivateNotes } from "@/lib/appview/readers";
import { upstreamError } from "@/lib/apiErrors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withAuth(async (agent) => {
  try {
    const routing = await resolveRouting(agent, await getSession());
    const days = await Promise.all(
      (await buildDiary(agent, agent.did, 50, routing.diary)).map(async (day) => ({
        ...day,
        // The caller's private notes over their own entries, by rkey.
        entries: await withPrivateNotes(
          agent,
          routing,
          day.entries.map((e) => ({ ...e, rkey: e.uri.split("/").pop() ?? "" })),
        ),
      })),
    );
    return NextResponse.json({ days });
  } catch (err) {
    return upstreamError(err);
  }
});
