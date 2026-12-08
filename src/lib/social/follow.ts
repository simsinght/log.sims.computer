/**
 * Who follows whom on tvlog, as the pages ask it: "do I follow X", "does X
 * follow me", my following / followers / friends (mutuals).
 *
 * The appview index answers when it can: it holds the at.stim.tv.follow
 * records of every account that has signed in here (backfill, Jetstream,
 * write-through; src/lib/appview), so "who follows me" and mutuals are
 * local queries among those accounts. Anyone else's follows come from
 * their own repo, read through safeFetch (./remote.ts) as ONE bounded
 * listRecords of their follows (≤ 200), never a getRecord at the viewer's
 * key: that would tell their PDS who is looking at their profile. The
 * viewer's own follows fall back to their PDS (through the session's
 * agent) until the index has read them.
 *
 * Short in-memory caches (a minute), dropped for the viewer on their own
 * follow writes (forgetFollowState).
 */
import type { Agent } from "@atproto/api";
import { getStore, indexReadiness } from "@/lib/appview/service";
import { listOwnFollows } from "@/lib/atproto/follows";
import { FOLLOW_COLLECTION, toFollow } from "@/lib/follows";
import { listPublicRecords } from "./remote";

const TTL_MS = 60_000;
const CACHE_MAX = 500;
/** Someone else's follows read from their PDS: 2 pages of 100, at most. */
const REMOTE_FOLLOW_PAGES = 2;
/** People lists (following, followers, friends): at most this many. */
export const PEOPLE_MAX = 500;

type Cached = { at: number; dids: string[] };
const g = globalThis as unknown as { __tvlogFollowState?: { own: Map<string, Cached>; theirs: Map<string, Cached> } };
const S = (g.__tvlogFollowState ??= { own: new Map(), theirs: new Map() });

function put(map: Map<string, Cached>, key: string, dids: string[]): string[] {
  if (map.size >= CACHE_MAX) map.delete(map.keys().next().value as string);
  map.set(key, { at: Date.now(), dids });
  return dids;
}

function fresh(map: Map<string, Cached>, key: string): string[] | null {
  const hit = map.get(key);
  return hit && Date.now() - hit.at < TTL_MS ? hit.dids : null;
}

/** After the viewer followed or unfollowed someone. */
export function forgetFollowState(viewer: string): void {
  S.own.delete(viewer);
}

/** The index, when it holds `did`'s follows and is current for it; else null. */
function indexFor(did: string) {
  const store = getStore();
  if (!store) return null;
  try {
    const acct = store.getAccount(did);
    if (!acct || acct.followsIndexedAt == null || !indexReadiness(did).ready) return null;
    return store;
  } catch {
    return null;
  }
}

/** Whom the signed-in account follows on tvlog (DIDs, newest first). */
export async function ownFollowing(agent: Agent & { did: string }): Promise<string[]> {
  const did = agent.did;
  const store = indexFor(did);
  if (store) return store.tvFollowing(did, PEOPLE_MAX).map((f) => f.did);
  const hit = fresh(S.own, did);
  if (hit) return hit;
  try {
    return put(S.own, did, (await listOwnFollows(agent, did)).map((f) => f.subject).slice(0, PEOPLE_MAX));
  } catch (err) {
    console.warn("[follow] own follows read failed", { error: (err as { name?: string })?.name ?? "unknown" });
    return [];
  }
}

/**
 * Accounts that follow `did` on tvlog, among those the index holds (every
 * account that has signed in here). Newest first.
 */
export function followersOf(did: string): string[] {
  const store = getStore();
  if (!store) return [];
  try {
    return store.tvFollowers(did, PEOPLE_MAX).map((f) => f.did);
  } catch {
    return [];
  }
}

/**
 * Whom `subject` follows on tvlog: the index when it holds them, else one
 * bounded read of their repo (cached a minute). Null when it couldn't be
 * read (the caller then says nothing).
 */
export async function theirFollowing(subject: string): Promise<string[] | null> {
  const store = indexFor(subject);
  if (store) return store.tvFollowing(subject, PEOPLE_MAX).map((f) => f.did);
  const hit = fresh(S.theirs, subject);
  if (hit) return hit;
  try {
    const r = await listPublicRecords(subject, FOLLOW_COLLECTION, { limit: 100, maxPages: REMOTE_FOLLOW_PAGES });
    const dids = r.records
      .map((x) => toFollow(x.rkey, x.value))
      .filter((f): f is NonNullable<typeof f> => f !== null && f.subject !== subject)
      .map((f) => f.subject);
    return put(S.theirs, subject, dids);
  } catch {
    return null;
  }
}

export interface FollowState {
  iFollow: boolean;
  followsMe: boolean;
}

/** How the viewer and `subject` stand. */
export async function followState(agent: Agent & { did: string }, subject: string): Promise<FollowState> {
  const [mine, theirs] = await Promise.all([ownFollowing(agent), theirFollowing(subject)]);
  return { iFollow: mine.includes(subject), followsMe: theirs?.includes(agent.did) ?? false };
}
