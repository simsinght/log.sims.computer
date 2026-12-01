import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { getShowWatches } from "@/lib/watchIndex";

export const runtime = "nodejs";

function intParam(raw: string | null, min: number): number | null {
  if (raw === null || !/^\d{1,9}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min ? n : null;
}

/**
 * The caller's diary watches of one episode, newest first, for the log
 * sheet's "Edit existing": GET /api/log/watches?show=&season=&episode=.
 * Read from the diary index (watchIndex), the per-episode source the show,
 * season and episode pages already use; no extra PDS scan once it's built.
 */
export async function GET(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const params = request.nextUrl.searchParams;
  const show = intParam(params.get("show"), 1);
  const season = intParam(params.get("season"), 0);
  const episode = intParam(params.get("episode"), 0);
  if (show === null || season === null || episode === null) {
    return NextResponse.json({ error: "Invalid episode" }, { status: 400 });
  }

  try {
    const routing = await resolveRouting(agent, await getSession());
    const watches = (
      await getShowWatches(agent, agent.did, routing.diary, show)
    )
      .filter((w) => w.season === season && w.episode === episode)
      .sort((a, b) =>
        a.watchedAt < b.watchedAt ? 1 : a.watchedAt > b.watchedAt ? -1 : 0,
      )
      .map((w) => ({
        rkey: w.rkey,
        watchedAt: w.watchedAt,
        tags: w.tags ?? [],
        note: w.note ?? null,
      }));
    return NextResponse.json(
      { watches },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Diary read failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
