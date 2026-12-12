import { NextResponse } from "next/server";
import { errorJson, errorResponse, readJsonObject, withAuth } from "@/lib/route";
import { isReplyRkey, parseReplySubject, parseReplyText } from "@/lib/replies";
import { ReplyError, postReply, removeReply, threadFor } from "@/lib/repliesServer";

export const runtime = "nodejs";

/**
 * Replies on notes (src/lib/replies.ts, src/lib/repliesServer.ts).
 *
 * GET ?author=&rkey=&audience=public|friends: the note's thread as the
 * caller may read it, oldest first: { replies: [{ replier, rkey, name,
 * handle, avatar, text, createdMs, own, friends }], partial }. `partial`:
 * some friends-space replies weren't fetched in time (ask again). A note
 * the caller can't read: 404.
 *
 * POST { author, rkey, audience, text } writes a reply (the caller's own
 * note too) in the home the note's audience decides: { reply }. Plain text,
 * 1-1000 characters after trimming (400 otherwise); 429 past the hourly
 * limits.
 *
 * DELETE ?rkey= deletes the caller's own reply `rkey` (wherever it lives).
 *
 * A session without the grant: 403 `{ reauth: "reply" | "friends" }`
 * WITHOUT the X-Tvlog-Reauth header (no global card): the composer offers
 * the sign-in itself.
 */
export const GET = withAuth(async (agent, request) => {
  const sp = request.nextUrl.searchParams;
  const parsed = parseReplySubject({
    author: sp.get("author") ?? undefined,
    rkey: sp.get("rkey") ?? undefined,
    audience: sp.get("audience") ?? undefined,
  });
  if (!parsed.ok) return errorJson(parsed.error);
  try {
    const thread = await threadFor(agent, agent.did, parsed);
    return NextResponse.json(thread, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return errorResponse(err, [ReplyError]);
  }
});

export const POST = withAuth(async (agent, request) => {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const parsed = parseReplySubject(body);
  if (!parsed.ok) return errorJson(parsed.error);
  const text = parseReplyText(body.text);
  if (!text.ok) return errorJson(text.error);
  try {
    const reply = await postReply(agent, agent.did, parsed, text.text);
    return NextResponse.json({ reply });
  } catch (err) {
    return errorResponse(err, [ReplyError]);
  }
});

export const DELETE = withAuth(async (agent, request) => {
  const rkey = request.nextUrl.searchParams.get("rkey") ?? "";
  if (!isReplyRkey(rkey)) return errorJson("A reply is required");
  try {
    await removeReply(agent, agent.did, rkey);
    return NextResponse.json({ deleted: true });
  } catch (err) {
    return errorResponse(err, [ReplyError]);
  }
});
