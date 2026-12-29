import { NextResponse } from "next/server";
import { errorJson, withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { errFields } from "@/lib/errors";
import { upstreamError } from "@/lib/apiErrors";
import { authorNotesPage } from "@/lib/authorNotes";
import { decodeNotesCursor } from "@/lib/ownNotesCore";
import { NO_STORE, personDidFor } from "@/lib/social/personRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/profile/<actor>/notes?cursor=<cursor> — the next page of
// /profile/<actor>/notes: that person's notes this caller may see
// (src/lib/authorNotes.ts: public, friends-only for a current mutual whose
// sign-in reads friends spaces, never private), newest first. The caller's
// own DID answers with their own list, as /api/profile/notes.
export const GET = withAuth<{ params: Promise<{ actor: string }> }>(async (agent, request, { params }) => {
  const cursor = request.nextUrl.searchParams.get("cursor") ?? undefined;
  if (cursor !== undefined && !decodeNotesCursor(cursor)) return errorJson("Bad cursor");
  const did = await personDidFor(params);
  if (typeof did !== "string") return did;
  try {
    const page = await authorNotesPage({ agent, session: await getSession() }, did, { cursor });
    return NextResponse.json(page, NO_STORE);
  } catch (err) {
    console.error("[notes] person page failed", errFields(err));
    return upstreamError(err);
  }
});
