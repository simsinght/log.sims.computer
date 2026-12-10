/**
 * Replies on the signed-in account's PDS (record shape and rules:
 * src/lib/replies.ts): the public repo for a public note's reply, the
 * account's own friends space for a friends-only note's. Writes go through
 * ./write (budget, metrics); the appview doesn't index this collection from
 * the write observer: src/lib/repliesServer.ts indexes each reply itself.
 * The key is chosen here (a TID), so both homes take the same create.
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, createRecord, deleteRecord, type WriteDestination } from "./write.ts";
import { grantedScope } from "./listCopy.ts";
import { FRIENDS_SPACE_KEY, FRIENDS_SPACE_TYPE, scopeCanReply, scopeCanReplyInFriends } from "./scopes.ts";
import { formatSpaceUri } from "./space-uri.ts";
import { nextTid } from "./privateNotes.ts";
import { logUri } from "../likes.ts";
import { REPLY_COLLECTION, buildReplyRecord, type ReplyVisibility } from "../replies.ts";

/**
 * Whether this session may write a reply into that home. App-password
 * sessions, and tokens whose scope can't be read, are let through (the PDS
 * decides; a refusal for scope reads the same).
 */
export async function sessionCanReply(agent: Agent, did: string, home: ReplyVisibility): Promise<boolean> {
  const scope = await grantedScope(agent).catch(() => undefined);
  if (scope === undefined || scope === null) return true;
  return home === "friends" ? scopeCanReplyInFriends(scope, did) : scopeCanReply(scope);
}

/**
 * Where a reply goes: a friends-only note's reply into the replier's OWN
 * friends space, anything else the public repo. The one place the home
 * becomes a destination.
 */
export function replyDest(did: string, home: ReplyVisibility): WriteDestination {
  return home === "friends"
    ? { kind: "space", spaceUri: formatSpaceUri({ authority: did, type: FRIENDS_SPACE_TYPE, skey: FRIENDS_SPACE_KEY }) }
    : PUBLIC_REPO;
}

/** Creates `did`'s reply `text` on the note on `author`'s log `rkey` (CID `cid`) in `home`. */
export async function createReply(
  agent: Agent,
  did: string,
  home: ReplyVisibility,
  subject: { author: string; rkey: string; cid: string },
  text: string,
  now: Date = new Date(),
): Promise<{ rkey: string; createdMs: number }> {
  const rkey = nextTid(now.getTime());
  await createRecord(agent, replyDest(did, home), {
    repo: did,
    collection: REPLY_COLLECTION,
    rkey,
    record: buildReplyRecord({ uri: logUri(subject.author, subject.rkey), cid: subject.cid }, text, now),
  });
  return { rkey, createdMs: now.getTime() };
}

/** Deletes `did`'s reply `replyRkey` from `home` (a no-op on the PDS when there is none). */
export async function deleteReply(agent: Agent, did: string, home: ReplyVisibility, replyRkey: string): Promise<void> {
  await deleteRecord(agent, replyDest(did, home), { repo: did, collection: REPLY_COLLECTION, rkey: replyRkey });
}
