import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { recordWatchWrite } from "@/lib/watchIndex";
import { PrivateNoteError, editLog } from "@/lib/atproto/privateNotes";
import { recordPrivateNoteWrite } from "@/lib/privateNotesIndex";

export const runtime = "nodejs";

// The app's note editor limit (the lexicon allows 3000 since 2026-12-06).
const MAX_NOTE_GRAPHEMES = 300;

// A record key as atproto allows it (diary records use TIDs).
const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;

function graphemeCount(s: string): number {
  return Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s),
  ).length;
}

/**
 * Edit (or clear, or add) the note on one of the caller's own diary records:
 * a read-modify-write of the same record, same rkey, in the same place the
 * diary lives (resolveRouting — the diary space for spaces accounts, which
 * fails closed rather than touching the public repo). Every other field of the
 * record is kept as it is. With private notes the text goes to the diary
 * space instead and the public log loses any note it had (editLog).
 *
 * Body: { rkey: string, note: string } — an empty/blank note removes it.
 */
export async function PUT(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const did = agent.did;

  let body: { rkey?: unknown; note?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const rkey = typeof body.rkey === "string" ? body.rkey : "";
  if (!RKEY_RE.test(rkey) || rkey === "." || rkey === "..") {
    return NextResponse.json({ error: "Invalid rkey" }, { status: 400 });
  }
  if (typeof body.note !== "string") {
    return NextResponse.json({ error: "Invalid note" }, { status: 400 });
  }
  const note = body.note.trim();
  if (graphemeCount(note) > MAX_NOTE_GRAPHEMES) {
    return NextResponse.json(
      { error: `Notes can be up to ${MAX_NOTE_GRAPHEMES} characters.` },
      { status: 400 },
    );
  }

  try {
    const routing = await resolveRouting(agent, await getSession());
    // Inline, or private (space first, then the public log without a note);
    // see editLog in @/lib/atproto/privateNotes.
    const space = routing.notes.spaceUri;
    const result = await editLog({
      agent,
      did,
      diary: routing.diary,
      notes: routing.notes,
      rkey,
      edit: { note },
      onNote: space
        ? (k, text) => recordPrivateNoteWrite(did, space, k, text)
        : undefined,
    });
    recordWatchWrite(did, routing.diary, rkey, result.record);

    return NextResponse.json({
      note: result.note,
      notePrivate: result.notePrivate,
    });
  } catch (err) {
    if (err instanceof PrivateNoteError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    const message = err instanceof Error ? err.message : "PDS write failed";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
