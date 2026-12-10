import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/errors";
import { upstreamError } from "@/lib/apiErrors";
import { ownNotesPage } from "@/lib/ownNotes";
import { decodeNotesCursor, parseNotesFilter } from "@/lib/ownNotesCore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/profile/notes?cursor=<cursor>[&home=public|friends|private] — the
// next page of /profile/notes: the caller's own notes across all three homes,
// newest first (src/lib/ownNotes.ts). Owner-only: the DID is the session's.
export const GET = withAuth(async (agent, request) => {
  const params = request.nextUrl.searchParams;
  const cursor = params.get("cursor") ?? undefined;
  if (cursor !== undefined && !decodeNotesCursor(cursor)) return errorJson("Bad cursor");
  try {
    const routing = await resolveRouting(agent, await getSession());
    const page = await ownNotesPage(agent, routing, { cursor, filter: parseNotesFilter(params.get("home")) });
    return NextResponse.json(page, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error("[notes] page failed", errFields(err));
    return upstreamError(err);
  }
});
