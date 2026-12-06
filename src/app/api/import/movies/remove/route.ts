import { NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import { upstreamError, upstreamErrorBody } from "@/lib/apiErrors";
import { isActive } from "@/lib/import/job";
import {
  claimMovieRemoval,
  releaseMovieRemoval,
  removeMovieRecords,
  type MovieRemovalCounts,
} from "@/lib/import/movieRemoval";
import { recordPrivateNoteWrite } from "@/lib/privateNotesIndex";
import { invalidateWatchIndex, recordWatchDelete } from "@/lib/watchIndex";
import { invalidateListItems } from "@/lib/atproto/listItemCache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Reading the account and up to a few thousand deletes in batches of 200.
export const maxDuration = 300;

function shape(c: MovieRemovalCounts) {
  return {
    logs: c.logs,
    shelfItems: c.shelfItems,
    watchlistItems: c.watchlistItems,
    lists: c.lists,
    notes: c.notes,
  };
}

/**
 * POST /api/import/movies/remove: deletes the signed-in account's movie
 * records (exactly the set src/lib/import/movieRemoval.ts selects: movie
 * logs, their private notes, movie items in its "watched_movies" /
 * "movie_watchlist" lists, then those lists once empty). No body.
 *
 *   200 { removed, remaining }   everything selected is gone (remaining all 0)
 *   429 { error, retryAfter?, removed, remaining } + Retry-After
 *       the write budget ran out part way (or before the first delete)
 *   503 { error, removed, remaining }   the PDS failed part way
 *   409 { error }   an import or another removal is running for the account
 *
 * Counts are { logs, shelfItems, watchlistItems, lists, notes }. Safe to call
 * again: each call re-reads the account and removes what is left.
 */
export async function POST() {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const did = agent.did;
  // No await between the import check and the claim, so an upload can't
  // start in between (the import route checks isRemovingMovies).
  const refused = claimMovieRemoval(did, isActive(did));
  if (refused) return NextResponse.json({ error: refused }, { status: 409 });
  try {
    const routing = await resolveRouting(agent, await getSession());
    const notesSpace = routing.diary.kind === "publicRepo" ? routing.notes.spaceUri : null;
    const result = await removeMovieRecords(agent, did, {
      diary: routing.diary,
      notesSpace,
      // The appview index hears every delete through the write observer
      // (src/lib/atproto/write.ts applyWrites); these are the in-memory ones
      // it doesn't reach.
      onLogDeleted: (rkey) => recordWatchDelete(did, routing.diary, rkey),
      onNoteDeleted: notesSpace ? (rkey) => recordPrivateNoteWrite(did, notesSpace, rkey, null) : undefined,
      onListItemsDeleted: () => invalidateListItems(did),
    });
    if (result.removed.logs > 0) invalidateWatchIndex(did);
    const body = { removed: shape(result.removed), remaining: shape(result.remaining) };
    if (!result.stopped) return NextResponse.json(body);
    console.error("[import/movies/remove] stopped part way", {
      did,
      removed: body.removed,
      remaining: body.remaining,
      ...errFields(result.stopped.error),
    });
    const err = upstreamErrorBody(result.stopped.error);
    return NextResponse.json(
      { ...err.body, ...body },
      {
        status: err.status,
        headers: err.retryAfter !== null ? { "Retry-After": String(err.retryAfter) } : undefined,
      },
    );
  } catch (err) {
    console.error("[import/movies/remove] failed", { did, ...errFields(err) });
    return upstreamError(err);
  } finally {
    releaseMovieRemoval(did);
  }
}
