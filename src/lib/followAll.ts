/**
 * Follow all (the /welcome screen's button, POST /api/suggestions/follow-all):
 * turns Bluesky suggestions on, reads the viewer's public Bluesky follows
 * once (the existing bounded read), and writes a tvlog follow record for
 * each of them who is a tvlog member and not already followed — never the
 * viewer, at most FOLLOW_ALL_MAX per tap, one at a time through the write
 * seam (write budget, metrics, write-through). Idempotent (a follow's key is
 * its subject). Stops at the first refusal: a session without the follow
 * grant answers `reauth` (the client signs in again and calls once more);
 * anything else (the write budget, the PDS) stops early and says so.
 * Nothing is ever followed later on its own: people who join afterwards
 * only get a home circle.
 */
import type { Agent } from "@atproto/api";
import { putFollow } from "@/lib/atproto/follows";
import { isReauthError } from "@/lib/atproto/scopes";
import { blueskyFollowsOnTvlog, setBlueskySuggest, syncFollowsFor } from "@/lib/friends/server";
import { forgetFollowState, ownFollowing } from "@/lib/social/follow";
import { peopleFor } from "@/lib/social/people";
import { followAllTargets } from "@/lib/follows";


export type FollowAllResult =
  | { ok: false; reason: "unavailable" | "reauth" }
  | {
      ok: true;
      /** How many were followed now. */
      followed: number;
      /** Up to three of them, for "Following Alex Garcia." */
      names: { did: string; handle: string | null; name: string }[];
      /** More were left (the cap, the write budget or an upstream error): Find friends has them. */
      stopped: boolean;
    };

export async function followAllFromBluesky(agent: Agent & { did: string }): Promise<FollowAllResult> {
  const viewer = agent.did;
  const on = await setBlueskySuggest(viewer, true);
  if (!on.ok) return { ok: false, reason: "unavailable" };
  const [candidates, mine] = await Promise.all([blueskyFollowsOnTvlog(viewer, 4_000, 500), ownFollowing(agent)]);
  const { dids, capped } = followAllTargets(candidates, new Set(mine), viewer);
  const done: string[] = [];
  let stopped = capped;
  for (const did of dids) {
    try {
      await putFollow(agent, viewer, did);
      done.push(did);
    } catch (err) {
      if (isReauthError(err) && done.length === 0) return { ok: false, reason: "reauth" };
      stopped = true;
      break;
    }
  }
  if (done.length) {
    forgetFollowState(viewer);
    syncFollowsFor(viewer);
  }
  const people = done.length ? await peopleFor(done.slice(0, 3), { following: new Set(done), followers: new Set() }, 3) : [];
  return {
    ok: true,
    followed: done.length,
    names: people.map((p) => ({ did: p.did, handle: p.handle, name: p.name })),
    stopped,
  };
}
