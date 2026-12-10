import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { getSession } from "@/lib/session";
import { welcomeListFor } from "@/lib/friends/server";
import { ownFollowing } from "@/lib/social/follow";
import { peopleFor } from "@/lib/social/people";
import { WELCOME_LIST_MAX, WELCOME_READ_MS, welcomeReadAllowed } from "@/lib/welcome";

export const runtime = "nodejs";

/**
 * GET: /welcome's list, once (src/lib/welcome.ts): only within the window
 * /api/welcome/start opened, and the window closes with this read. The
 * account's Bluesky follows who are tvlog members and not followed yet, at
 * most WELCOME_LIST_MAX with a count of the rest. `{ people: [] }` sends the
 * screen home: nobody found, the read didn't finish in time, or no window.
 */
export const GET = withAuth(async (agent) => {
  const session = await getSession();
  if (!welcomeReadAllowed(session.welcomeUntil, Date.now())) return NextResponse.json({ people: [], more: 0 });
  session.welcomeUntil = undefined;
  await session.save();
  const [list, mine] = await Promise.all([welcomeListFor(agent.did, WELCOME_READ_MS - 1500), ownFollowing(agent)]);
  const following = new Set(mine);
  const dids = list.dids.filter((d) => d !== agent.did && !following.has(d));
  if (!list.done || dids.length === 0) return NextResponse.json({ people: [], more: 0 });
  const people = await peopleFor(dids, { following, followers: new Set() }, WELCOME_LIST_MAX);
  return NextResponse.json({ people, more: Math.max(0, dids.length - people.length) });
});
