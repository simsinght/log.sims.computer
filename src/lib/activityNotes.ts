import type { Agent } from "@atproto/api";
import { getSession } from "@/lib/session";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { friendNoteTextsFor } from "@/lib/friendsNotes/server";

/**
 * /activity's friends-only notes, wired here (friends/server.ts can't import
 * friendsNotes without a cycle): the viewer's friends-space access, then
 * friendNoteTextsFor with their own credential.
 */
export async function activityFriendNotes(
  agent: Agent & { did: string },
): Promise<(keys: { did: string; rkey: string }[]) => Promise<Map<string, string>>> {
  let access: "ok" | "reauth" | "unavailable" | undefined;
  try {
    access = (await friendsRouteFor(agent, await getSession()))?.access;
  } catch {
    access = undefined;
  }
  return (keys) => friendNoteTextsFor({ agent, viewer: agent.did, access, keys });
}
