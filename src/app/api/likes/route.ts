import { NextResponse } from "next/server";
import { errorJson, errorResponse, readJsonObject, withAuth } from "@/lib/route";
import { parseLikeSubject } from "@/lib/likes";
import { LikeError, likeNote, likersOf, unlikeNote } from "@/lib/likesServer";
import { isPlausibleRkey } from "@/lib/friends/feed";

export const runtime = "nodejs";

/**
 * Likes on notes (src/lib/likes.ts, src/lib/likesServer.ts).
 *
 * PUT { author, rkey, audience: "public" | "friends" } likes the note on
 * `author`'s log `rkey` as the viewer saw it; DELETE ?author=&rkey= takes
 * the like back. Both idempotent (the record key is the subject's). Not
 * one's own note (400); a note the viewer can't read: 404.
 *
 * A session without the grant: 403 `{ reauth: "like" | "friends" }` WITHOUT
 * the X-Tvlog-Reauth header (no global card): the heart offers the sign-in
 * itself ("like": sign in again; "friends": the friends-space consent).
 *
 * GET ?rkey= lists who liked the CALLER's own note `rkey` (only the author
 * sees who): { likers: [{ did, name, handle, avatar }] }.
 */
export const PUT = withAuth(async (agent, request) => {
  const body = await readJsonObject(request);
  if (body instanceof Response) return body;
  const parsed = parseLikeSubject(body, agent.did, true);
  if (!parsed.ok) return errorJson(parsed.error);
  try {
    await likeNote(agent, agent.did, { author: parsed.author, rkey: parsed.rkey, audience: parsed.audience ?? "public" });
    return NextResponse.json({ liked: true });
  } catch (err) {
    return errorResponse(err, [LikeError]);
  }
});

export const DELETE = withAuth(async (agent, request) => {
  const sp = request.nextUrl.searchParams;
  const parsed = parseLikeSubject({ author: sp.get("author") ?? undefined, rkey: sp.get("rkey") ?? undefined }, agent.did, false);
  if (!parsed.ok) return errorJson(parsed.error);
  try {
    await unlikeNote(agent, agent.did, { author: parsed.author, rkey: parsed.rkey });
    return NextResponse.json({ liked: false });
  } catch (err) {
    return errorResponse(err, [LikeError]);
  }
});

export const GET = withAuth(async (agent, request) => {
  const rkey = request.nextUrl.searchParams.get("rkey") ?? "";
  if (!isPlausibleRkey(rkey)) return errorJson("A note is required");
  const likers = await likersOf(agent.did, rkey);
  return NextResponse.json({ likers }, { headers: { "Cache-Control": "no-store" } });
});
