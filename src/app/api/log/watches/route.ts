import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { showDiaryWatches } from "@/lib/appview/readers";
import { upstreamError } from "@/lib/apiErrors";

export const runtime = "nodejs";

function intParam(raw: string | null, min: number): number | null {
  if (raw === null || !/^\d{1,9}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= min ? n : null;
}

/**
 * The caller's diary watches of one episode, newest first, for the log
 * sheet's "Edit existing": GET /api/log/watches?show=&season=&episode=.
 * Read through the same reader the show, season and episode pages use: the
 * appview index when it is ready, the in-memory diary index otherwise.
 */
export const GET = withAuth(async (agent, request) => {
  const params = request.nextUrl.searchParams;
  const show = intParam(params.get("show"), 1);
  const season = intParam(params.get("season"), 0);
  const episode = intParam(params.get("episode"), 0);
  if (show === null || season === null || episode === null) return errorJson("Invalid episode");

  try {
    const routing = await resolveRouting(agent, await getSession());
    const watches = (
      await showDiaryWatches(agent, routing, show)
    )
      .filter((w) => w.season === season && w.episode === episode)
      .sort((a, b) =>
        a.watchedAt < b.watchedAt ? 1 : a.watchedAt > b.watchedAt ? -1 : 0,
      )
      .map((w) => ({
        rkey: w.rkey,
        watchedAt: w.watchedAt,
        ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
        tags: w.tags ?? [],
        note: w.note ?? null,
        notePrivate: w.notePrivate === true,
        noteFriends: w.noteFriends === true,
      }));
    return NextResponse.json(
      { watches },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return upstreamError(err);
  }
});
