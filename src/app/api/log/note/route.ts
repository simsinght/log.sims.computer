import { NextResponse } from "next/server";
import { errorJson, errorResponse, readJsonObject, withAuth } from "@/lib/route";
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
import { preparePrivateNote } from "@/lib/privateNotesSpace";
import { forgetNoteLikes } from "@/lib/likesServer";
import { forgetNoteReplies } from "@/lib/repliesServer";
import { checkNote } from "@/lib/watchEdit";

export const runtime = "nodejs";

// A record key as atproto allows it (diary records use TIDs).
const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;

/**
 * What the note editors offer: GET /api/log/note answers
 * { choice: boolean, default: "public" | "friends" | "private",
 *   friends: "ok" | "reauth" | "unavailable",
 *   private: "ok" | "reauth" | "unavailable" }.
 * `friends` and `private` say whether each is offered: "ok" (this sign-in
 * can write there), "reauth" (offered; choosing it shows one quiet line
 * with the sign-in, the same "grant" sign-in for both, at that point only),
 * "unavailable" (not offered: app passwords, a PDS without spaces, the
 * account's mode unread; FriendsRoute / privateNotesAccess). `choice` is
 * private === "ok" (kept for older pages). The editors show the control
 * when either is offered, preselecting `default` (the Settings choice) for
 * a new note. A whole diary in a space, or routing failing: no control,
 * and notes go where the account's default says.
 */
export const GET = withAuth(async (agent) => {
  const headers = { "Cache-Control": "no-store" };
  try {
    const routing = await resolveRouting(agent, await getSession());
    const notes = routing.notes;
    const repo = routing.diary.kind === "publicRepo";
    const friends = repo ? (notes.friends?.access ?? "unavailable") : "unavailable";
    const priv = repo ? (notes.private ?? "unavailable") : "unavailable";
    if (friends === "ok") friendsActivity(agent, agent.did);
    return NextResponse.json(
      {
        choice: repo && notes.choice === true,
        default: notes.write === "private" ? "private" : notes.write === "friends" ? "friends" : "public",
        friends,
        private: priv,
      },
      { headers },
    );
  } catch {
    return NextResponse.json({ choice: false, default: "public", friends: "unavailable", private: "unavailable" }, { headers });
  }
});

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
export const PUT = withAuth(async (agent, request) => {
  const did = agent.did;

  const body = await readJsonObject<{ rkey?: unknown; note?: unknown; noteVisibility?: unknown }>(request);
  if (body instanceof Response) return body;

  const rkey = typeof body.rkey === "string" ? body.rkey : "";
  if (!RKEY_RE.test(rkey) || rkey === "." || rkey === "..") return errorJson("Invalid rkey");
  // The shared note limit (MAX_NOTE_GRAPHEMES in @/lib/watchEdit).
  const checked = checkNote(body.note);
  if (!checked.ok) return errorJson(checked.error);
  const visibility = parseNoteVisibility(body.noteVisibility);
  if (!visibility.ok) return errorJson("Invalid noteVisibility");
  const note = checked.value;

  try {
    const routing = await resolveRouting(agent, await getSession());
    // Inline, or private (space first, then the public log without a note);
    // see editLog in @/lib/atproto/privateNotes.
    const space = routing.notes.spaceUri;
    await prepareFriendsEdit(agent, did, routing.notes, visibility.value);
    await preparePrivateNote(agent, did, routing.notes, routing.diary, visibility.value, note);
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
    // The note was removed: its likes and replies (and their notifications) go too.
    if (!result.note) {
      forgetNoteLikes(did, rkey);
      forgetNoteReplies(did, rkey);
    }

    return NextResponse.json({
      note: result.note,
      notePrivate: result.notePrivate,
      noteFriends: result.noteFriends,
    });
  } catch (err) {
    return errorResponse(err, [PrivateNoteError]);
  }
});
