import { NextRequest, NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import {
  NOTES_MESSAGES,
  SettingsError,
  enableFriendsNotes,
  enablePrivateNotes,
  writeNoteVisibility,
} from "@/lib/privateNotesSettings";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { errFields } from "@/lib/atproto/spaces";
import { upstreamError } from "@/lib/apiErrors";

export const runtime = "nodejs";

/**
 * Settings' Notes row. Body: { visibility: "public" | "friends" | "private" }.
 *
 * - "public": writes noteVisibility "public" to the account's settings
 *   record. Notes already kept private stay where they are.
 * - "private": with a token from the spaces client, runs the checks and
 *   writes the setting (enablePrivateNotes). Otherwise answers
 *   { reauth: true }: the page then posts to /api/auth/upgrade, which asks
 *   the PDS for the space grants and finishes after the callback.
 *
 * Answers { noteVisibility, result?, message? } with the setting as it now
 * is; `message` is one plain line for the page.
 */
export async function POST(request: NextRequest) {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  let body: { visibility?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  const session = await getSession();

  if (body.visibility === "public") {
    try {
      await writeNoteVisibility(agent, session, "public");
      return NextResponse.json({
        noteVisibility: "public",
        result: "off",
        message: NOTES_MESSAGES.off,
      });
    } catch (err) {
      if (err instanceof SettingsError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      console.error("[settings/notes] turning private notes off failed", errFields(err));
      return upstreamError(err, {
        message: "Couldn't save the setting to your PDS. Try again in a moment.",
      });
    }
  }

  if (body.visibility === "private") {
    if (session.method !== "oauth") {
      return NextResponse.json({
        noteVisibility: "public",
        result: "app-password",
        message: NOTES_MESSAGES["app-password"],
      });
    }
    if (session.oauthClient !== "spaces" || session.spacesUnauthorized) {
      return NextResponse.json({ reauth: true });
    }
    const result = await enablePrivateNotes(agent, session);
    if (result === "unauthorized") return NextResponse.json({ reauth: true });
    return NextResponse.json({
      noteVisibility: result === "on" ? "private" : "public",
      result,
      message: NOTES_MESSAGES[result],
    });
  }

  if (body.visibility === "friends") {
    // Friends-only by default: with access from this sign-in, the space,
    // its members and then the setting (enableFriendsNotes). An OAuth
    // session without the grant answers { reauth: "friends" }: the page
    // posts to /api/auth/upgrade (for=friends), which finishes after the
    // callback. No access at all: one plain line, nothing changed.
    const route = await friendsRouteFor(agent, session);
    if (route?.access === "reauth") return NextResponse.json({ reauth: "friends" });
    const result = route?.access === "ok" ? await enableFriendsNotes(agent, session) : "friends-unavailable";
    return NextResponse.json({
      noteVisibility: result === "friends" ? "friends" : (session.diaryMode?.noteVisibility ?? "public"),
      result,
      message: NOTES_MESSAGES[result],
    });
  }

  return NextResponse.json({ error: "Invalid visibility" }, { status: 400 });
}
