import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { recordWatchWrite } from "@/lib/watchIndex";
import {
  PrivateNoteError,
  editLog,
  parseNoteVisibility,
} from "@/lib/atproto/privateNotes";
import { recordPrivateNoteWrite } from "@/lib/privateNotesIndex";
import { friendsActivity, prepareFriendsEdit, recordFriendsNoteWrite } from "@/lib/friendsNotes/server";
import { upstreamError } from "@/lib/apiErrors";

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
 * What the note editors offer: GET /api/log/note answers
 * { choice: boolean, default: "public" | "friends" | "private",
 *   friends: "ok" | "reauth" | "unavailable" }.
 * `choice` is true when this session can keep a note in the diary space too
 * (routing.notes.choice: a public-repo diary whose mode was read, with a
 * spaces-client token the PDS authorized): the editors then offer Private.
 * `friends` says whether Friends is offered: "ok" (this sign-in can write
 * friends-only notes), "reauth" (offered; choosing it asks to sign in again,
 * at that point only), "unavailable" (not offered). The editors show the
 * control when either applies, preselecting `default` (the Settings choice)
 * for a new note. A whole diary in a space, or routing failing: no control,
 * and notes go where the account's default says.
 */
export async function GET() {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const headers = { "Cache-Control": "no-store" };
  try {
    const routing = await resolveRouting(agent, await getSession());
    const notes = routing.notes;
    const repo = routing.diary.kind === "publicRepo";
    const friends = repo ? (notes.friends?.access ?? "unavailable") : "unavailable";
    if (friends === "ok") friendsActivity(agent, agent.did);
    return NextResponse.json(
      {
        choice: repo && notes.choice === true,
        default: notes.write === "private" ? "private" : notes.write === "friends" ? "friends" : "public",
        friends,
      },
      { headers },
    );
  } catch {
    return NextResponse.json({ choice: false, default: "public", friends: "unavailable" }, { headers });
  }
}

/**
 * Edit (or clear, or add) the note on one of the caller's own diary records:
 * a read-modify-write of the same record, same rkey, in the same place the
 * diary lives (resolveRouting — the diary space for spaces accounts, which
 * fails closed rather than touching the public repo). Every other field of the
 * record is kept as it is. With private notes the text goes to the diary
 * space instead and the public log loses any note it had (editLog).
 *
 * Body: { rkey: string, note: string, noteVisibility?: "public" | "friends" | "private" }
 * — an empty/blank note removes it (from whichever home held it).
 * `noteVisibility` is the owner's choice of home for this note: a different
 * one moves it (editLog). Absent: the account's routing decides, as before.
 */
export async function PUT(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const did = agent.did;

  let body: { rkey?: unknown; note?: unknown; noteVisibility?: unknown };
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
  const visibility = parseNoteVisibility(body.noteVisibility);
  if (!visibility.ok) {
    return NextResponse.json({ error: "Invalid noteVisibility" }, { status: 400 });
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
    await prepareFriendsEdit(agent, did, routing.notes, visibility.value);
    const result = await editLog({
      agent,
      did,
      diary: routing.diary,
      notes: routing.notes,
      rkey,
      edit: { note, visibility: visibility.value },
      onNote: space
        ? (k, text) => recordPrivateNoteWrite(did, space, k, text)
        : undefined,
      onFriendsNote: (k, value) => recordFriendsNoteWrite(did, k, value),
    });
    recordWatchWrite(did, routing.diary, rkey, result.record);

    return NextResponse.json({
      note: result.note,
      notePrivate: result.notePrivate,
      noteFriends: result.noteFriends,
    });
  } catch (err) {
    if (err instanceof PrivateNoteError) {
      return NextResponse.json(
        { error: err.message, ...(err.reauth ? { reauth: err.reauth } : {}) },
        { status: err.status },
      );
    }
    return upstreamError(err);
  }
}
