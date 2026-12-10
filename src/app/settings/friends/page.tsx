import { requireAgent } from "@/lib/requireAuth";
import { blueskyFollowsOnTvlog, blueskySuggestState } from "@/lib/friends/server";
import { followersOf, ownFollowing } from "@/lib/social/follow";
import { peopleFor } from "@/lib/social/people";
import PeopleList from "@/components/PeopleList";
import FindSomeone from "@/components/FindSomeone";
import { BlueskyOptIn, BlueskyOptOut, FollowAll } from "@/components/BlueskySuggest";
import { Page, PageTitle } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";

export const dynamic = "force-dynamic";

// Find friends (Settings > Find friends): people who follow you on tvlog
// and you don't follow back yet; then, only if you asked for it (here, or
// "See who you know on tvlog?" on the home), your Bluesky follows who are on
// tvlog (the server already knows: signed in here, or public logs seen; no
// crawl), each with Follow, plus Follow all; or the button that asks. Then
// a handle search. Nothing is ever followed without a tap.
const MAX_PEOPLE = 100;

export default async function FindFriendsPage() {
  const agent = await requireAgent();
  const viewer = agent.did;
  const bluesky = blueskySuggestState(viewer);
  const [mine, bsky] = await Promise.all([
    ownFollowing(agent),
    bluesky === "on" ? blueskyFollowsOnTvlog(viewer) : Promise.resolve([]),
  ]);
  const followers = followersOf(viewer);
  const following = new Set(mine);
  const rel = { following, followers: new Set(followers) };
  const [followerRows, bskyRows] = await Promise.all([
    peopleFor(followers.filter((d) => !following.has(d) && d !== viewer), rel, MAX_PEOPLE),
    peopleFor(bsky.filter((d) => d !== viewer), rel, MAX_PEOPLE),
  ]);
  const notFollowed = bskyRows.filter((p) => !p.iFollow).map((p) => p.did);

  return (
    <Page>
      <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
        <PageTitle>Find friends</PageTitle>
        {followerRows.length > 0 && (
          <section aria-labelledby="follows-you-heading" className="mt-6">
            <h2 id="follows-you-heading" className={`mb-1 ${sectionHeading}`}>
              Follows you
            </h2>
            <PeopleList people={followerRows} viewer={viewer} />
          </section>
        )}
        {bluesky !== "unavailable" && (
          <section aria-labelledby="bluesky-heading" className="mt-6" data-bluesky={bluesky ?? "unasked"}>
            <div className="mb-1 flex min-h-7 items-center justify-between gap-4">
              <h2 id="bluesky-heading" className={sectionHeading}>
                From Bluesky
              </h2>
              {bluesky === "on" && <FollowAll dids={notFollowed} />}
            </div>
            {bluesky !== "on" ? (
              <div className="mt-2">
                <BlueskyOptIn />
              </div>
            ) : (
              <>
                {bskyRows.length > 0 ? (
                  // Remounted when the follow states change (Follow all).
                  <PeopleList key={notFollowed.length} people={bskyRows} viewer={viewer} />
                ) : (
                  <p className="text-sm text-gray-500">None of the people you follow on Bluesky are on tvlog yet.</p>
                )}
                <div className="mt-3">
                  <BlueskyOptOut />
                </div>
              </>
            )}
          </section>
        )}
        <div className="mt-8">
          <FindSomeone />
        </div>
      </div>
    </Page>
  );
}
