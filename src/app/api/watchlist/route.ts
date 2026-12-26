import { NextResponse } from "next/server";
import { errorJson, parseTmdbId, readJsonObject, trimmedString, withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { addToWatchlist, removeFromWatchlist } from "@/lib/atproto/records";
import { upstreamError } from "@/lib/apiErrors";

export const runtime = "nodejs";

export const POST = withAuth(async (agent, request) => {
  const body = await readJsonObject<{ tmdbId?: unknown; title?: unknown; fromWatched?: unknown }>(request);
  if (body instanceof Response) return body;

  const tmdbId = parseTmdbId(body.tmdbId);
  if (tmdbId === null) return errorJson("Invalid tmdbId");
  const title = trimmedString(body.title);
  if (!title) return errorJson("Missing title");

  try {
    const routing = await resolveRouting(agent, await getSession());
    // `state`: where the show is now ("watchlist", or "watched" for a fully
    // watched show, which stays put). A show in progress moves onto the
    // watchlist with its watched episodes (addToWatchlist); with
    // `fromWatched` (Discover's season card) a Watched Shows one does too.
    const { ref, state } = await addToWatchlist(
      agent,
      agent.did,
      { tmdbId, title, fromWatched: body.fromWatched === true },
      routing.watchlist,
    );
    return NextResponse.json({ listItemUri: ref.uri, state });
  } catch (err) {
    return upstreamError(err);
  }
});

export const DELETE = withAuth(async (agent, request) => {
  const tmdbId = parseTmdbId(request.nextUrl.searchParams.get("tmdbId"));
  if (tmdbId === null) return errorJson("Invalid tmdbId");

  try {
    const routing = await resolveRouting(agent, await getSession());
    // `state`: "none", or "watching" when the show had watched episodes and
    // moved to Currently Watching rather than being deleted.
    const { removed, state } = await removeFromWatchlist(
      agent,
      agent.did,
      tmdbId,
      routing.watchlist,
    );
    return NextResponse.json({ removed, state });
  } catch (err) {
    return upstreamError(err);
  }
});
