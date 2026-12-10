import Link from "next/link";
import { requireAgent } from "@/lib/requireAuth";
import { activityFor, blueskySuggestState } from "@/lib/friends/server";
import { FollowAllLine } from "@/components/BlueskySuggest";
import { getSession } from "@/lib/session";
import { activityFriendNotes } from "@/lib/activityNotes";
import ActivityFeed from "@/components/ActivityFeed";
import { Page, PageTitle } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// What the people you follow on tvlog have logged, newest first (the home
// row's "See all"): the network log index, collapsed like the row, 30 at a
// time. Bounded by what the index keeps: the last 30 days, ≤ 30 logs per
// account. The home's "just joined" circles are not here (home-only).
export default async function ActivityPage() {
  const agent = await requireAgent();
  const session = await getSession();
  const ask = blueskySuggestState(agent.did) === null;
  const first = await activityFor(agent.did, null, { friendNotes: await activityFriendNotes(agent) });

  return (
    <Page>
      <div className="container mx-auto max-w-2xl px-4 pb-36 pt-8 sm:pb-12">
        <PageTitle>Activity</PageTitle>
        {ask && <FollowAllLine viewer={session.handle ?? agent.did} className="mt-3" />}
        <div className="mt-6">
          {first.items.length === 0 ? (
            <p className="text-sm text-gray-500">
              Nothing from people you follow in the last 30 days.{" "}
              <Link href="/settings/friends" className="text-gray-300 hover:text-white">
                Find friends
              </Link>
            </p>
          ) : (
            <ActivityFeed initial={first.items} initialCursor={first.next} />
          )}
        </div>
      </div>
    </Page>
  );
}
