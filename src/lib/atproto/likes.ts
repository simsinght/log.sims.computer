/**
 * Likes on the signed-in account's PDS (record shape and key:
 * src/lib/likes.ts): the public repo for a public note's like, the account's
 * own friends space for a friends-only note's. Writes go through ./write
 * (budget, metrics); the appview doesn't index this collection from the
 * write observer: src/lib/likesServer.ts indexes each like itself.
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, deleteRecord, putRecord, type WriteDestination } from "./write.ts";
import { grantedScope } from "./listCopy.ts";
import { FRIENDS_SPACE_KEY, FRIENDS_SPACE_TYPE, scopeCanLike, scopeCanLikeInFriends } from "./scopes.ts";
import { formatSpaceUri } from "./space-uri.ts";
import { LIKE_COLLECTION, buildLikeRecord, likeRkeyFor, logUri, type LikeVisibility } from "../likes.ts";

/**
 * Whether this session may write a like into that home. App-password
 * sessions, and tokens whose scope can't be read, are let through (the PDS
 * decides; a refusal for scope reads the same).
 */
export async function sessionCanLike(agent: Agent, did: string, home: LikeVisibility): Promise<boolean> {
  const scope = await grantedScope(agent).catch(() => undefined);
  if (scope === undefined || scope === null) return true;
  return home === "friends" ? scopeCanLikeInFriends(scope, did) : scopeCanLike(scope);
}

/**
 * Where a like goes: a friends-only note's like into the liker's OWN
 * friends space (spaces.ts friendsSpaceUri, built here from the same parts
 * so scripts/likes-check.ts can load this file), anything else the public
 * repo. The one place the home becomes a destination.
 */
export function likeDest(did: string, home: LikeVisibility): WriteDestination {
  return home === "friends"
    ? { kind: "space", spaceUri: formatSpaceUri({ authority: did, type: FRIENDS_SPACE_TYPE, skey: FRIENDS_SPACE_KEY }) }
    : PUBLIC_REPO;
}

/** Puts `did`'s like of the note on `author`'s log `rkey` (CID `cid`) in `home`. Idempotent (the key is the subject's). */
export async function putLike(
  agent: Agent,
  did: string,
  home: LikeVisibility,
  subject: { author: string; rkey: string; cid: string },
  now: Date = new Date(),
): Promise<{ rkey: string; createdMs: number }> {
  const rkey = likeRkeyFor(subject.author, subject.rkey);
  await putRecord(agent, likeDest(did, home), {
    repo: did,
    collection: LIKE_COLLECTION,
    rkey,
    record: buildLikeRecord({ uri: logUri(subject.author, subject.rkey), cid: subject.cid }, now),
  });
  return { rkey, createdMs: now.getTime() };
}

/** Deletes `did`'s like of the note from `home` (a no-op on the PDS when there is none). */
export async function deleteLike(
  agent: Agent,
  did: string,
  home: LikeVisibility,
  subject: { author: string; rkey: string },
): Promise<void> {
  await deleteRecord(agent, likeDest(did, home), {
    repo: did,
    collection: LIKE_COLLECTION,
    rkey: likeRkeyFor(subject.author, subject.rkey),
  });
}
