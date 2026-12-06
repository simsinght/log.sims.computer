import { NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { buildDiary } from "@/lib/diary";
import { withPrivateNotes } from "@/lib/appview/readers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  try {
    const routing = await resolveRouting(agent, await getSession());
    const caller = agent as typeof agent & { did: string };
    const days = await Promise.all(
      (await buildDiary(agent, agent.did, 50, routing.diary)).map(async (day) => ({
        ...day,
        // The caller's private notes over their own entries, by rkey.
        entries: await withPrivateNotes(
          caller,
          routing,
          day.entries.map((e) => ({ ...e, rkey: e.uri.split("/").pop() ?? "" })),
        ),
      })),
    );
    return NextResponse.json({ days });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load diary";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
