import { requireAgent } from "@/lib/requireAuth";
import { blueskyFollowsOnTvlog } from "@/lib/friends/server";
import { followersOf, ownFollowing } from "@/lib/social/follow";
import { peopleFor } from "@/lib/social/people";
import PeopleList from "@/components/PeopleList";
import FindSomeone from "@/components/FindSomeone";

export const dynamic = "force-dynamic";

// Find friends (Settings > Find friends): people who follow you on tvlog
// and you don't follow back yet, then your Bluesky follows who are on tvlog
// (the server already knows: signed in here, or public logs seen; no crawl.
// Your Bluesky follow list is the Friends row's cached one, read when absent
// or stale through the same bounded mechanism). Then a handle search.
const MAX_PEOPLE = 100;

export default async function FindFriendsPage() {
  const agent = await requireAgent();
  const viewer = agent.did;
  const [mine, bsky] = await Promise.all([ownFollowing(agent), blueskyFollowsOnTvlog(viewer)]);
  const followers = followersOf(viewer);
  const following = new Set(mine);
  const followerSet = new Set(followers);
  // Followers not followed back first (the ones to answer), then Bluesky
  // follows on tvlog (followed already or not; the button says).
  const order = [...followers.filter((d) => !following.has(d)), ...bsky].filter((d) => d !== viewer);
  const people = await peopleFor(order, { following, followers: followerSet }, MAX_PEOPLE);

  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
        <h1 className="text-3xl font-bold tracking-tight">Find friends</h1>
        <div className="mt-6">
          {people.length > 0 ? (
            <PeopleList people={people} viewer={viewer} />
          ) : (
            <p className="text-sm text-gray-500">None of the people you follow on Bluesky are on tvlog yet.</p>
          )}
        </div>
        <div className="mt-8">
          <FindSomeone />
        </div>
      </div>
    </div>
  );
}
