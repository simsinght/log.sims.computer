/**
 * Follows on the signed-in account's PDS (record shape and key:
 * src/lib/follows.ts). Always the PUBLIC repo, whatever the diary mode.
 * Writes go through ./write (budget, metrics, appview write-through).
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, deleteRecord, getRecord, listRecords, putRecord } from "./write.ts";
import { rkeyFromUri } from "./writeObserver.ts";
import { grantedScope } from "./listCopy.ts";
import { ReauthRequiredError, scopeCanFollow } from "./scopes.ts";
import { FOLLOW_COLLECTION, buildFollowRecord, followRkey, toFollow, type Follow } from "../follows.ts";

// A follow list walked from the PDS (the index is the usual answer): 10
// pages of 100 is more than anyone follows here, and bounds a page render.
const MAX_PAGES = 10;

/**
 * Whether this session may write follows. App-password sessions can write
 * anything; a token whose scope can't be read is let through (the PDS
 * decides, and a refusal for scope is turned into the same answer).
 */
export async function sessionCanFollow(agent: Agent): Promise<boolean> {
  const scope = await grantedScope(agent);
  if (scope === undefined || scope === null) return true;
  return scopeCanFollow(scope);
}

/** Follows `subject` (idempotent: the key is the subject, putRecord). ReauthRequiredError without the grant. */
export async function putFollow(agent: Agent, did: string, subject: string): Promise<{ rkey: string }> {
  if (!(await sessionCanFollow(agent))) throw new ReauthRequiredError();
  const rkey = followRkey(subject);
  await putRecord(agent, PUBLIC_REPO, {
    repo: did,
    collection: FOLLOW_COLLECTION,
    rkey,
    record: buildFollowRecord(subject),
  });
  return { rkey };
}

/** Unfollows `subject` (a no-op on the PDS when there is no follow). */
export async function deleteFollow(agent: Agent, did: string, subject: string): Promise<{ rkey: string }> {
  if (!(await sessionCanFollow(agent))) throw new ReauthRequiredError();
  const rkey = followRkey(subject);
  await deleteRecord(agent, PUBLIC_REPO, { repo: did, collection: FOLLOW_COLLECTION, rkey });
  return { rkey };
}

/** Whether the account follows `subject`: one getRecord at the subject's key. */
export async function getOwnFollow(agent: Agent, did: string, subject: string): Promise<boolean> {
  const r = await getRecord(agent, PUBLIC_REPO, { repo: did, collection: FOLLOW_COLLECTION, rkey: followRkey(subject) });
  return r !== null && toFollow(rkeyFromUri(r.uri), r.value) !== null;
}

/** Every usable follow in the account's repo, newest first (bounded walk). */
export async function listOwnFollows(agent: Agent, did: string): Promise<Follow[]> {
  const out: Follow[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, PUBLIC_REPO, { repo: did, collection: FOLLOW_COLLECTION, limit: 100, cursor });
    for (const r of res.records) {
      const f = toFollow(rkeyFromUri(r.uri), r.value);
      if (f && f.subject !== did) out.push(f);
    }
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) break;
  }
  return out.sort((a, b) => b.createdMs - a.createdMs);
}
