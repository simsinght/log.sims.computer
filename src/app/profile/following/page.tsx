import Link from "next/link";
import { requireAgent } from "@/lib/requireAuth";
import { getSession } from "@/lib/session";
import { ownDisplayName } from "@/lib/displayNameServer";
import { followersOf, ownFollowing } from "@/lib/social/follow";
import { peopleFor } from "@/lib/social/people";
import PeopleList from "@/components/PeopleList";
import { Page, PageTitle } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";
import { handleAsName } from "@/lib/displayName";

export const dynamic = "force-dynamic";

// Whom you follow on tvlog and who follows you (from /profile's "Following
// N · Followers N"), as two sections, titled with your name like someone
// else's (/profile/<handle>/following). Follow back from the Followers list.
const MAX_PEOPLE = 200;

export default async function FollowingPage() {
  const agent = await requireAgent();
  const viewer = agent.did;
  const session = await getSession();
  const [mine, tvName] = await Promise.all([ownFollowing(agent), ownDisplayName(agent)]);
  const followers = followersOf(viewer);
  const rel = { following: new Set(mine), followers: new Set(followers) };
  const [followingRows, followerRows] = await Promise.all([
    peopleFor(mine, rel, MAX_PEOPLE),
    peopleFor(followers, rel, MAX_PEOPLE),
  ]);
  const name = tvName ?? session.displayName?.trim() ?? handleAsName(session.handle) ?? "You";

  return (
    <Page>
      <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
        <PageTitle>{name}</PageTitle>
        <section aria-labelledby="following-heading" className="mt-6">
          <h2 id="following-heading" className={`mb-1 ${sectionHeading}`}>
            Following
          </h2>
          {followingRows.length > 0 ? (
            <PeopleList people={followingRows} viewer={viewer} />
          ) : (
            <p className="text-sm text-gray-500">
              You don&apos;t follow anyone on tvlog yet.{" "}
              <Link href="/settings/friends" className="text-gray-300 hover:text-white">
                Find friends
              </Link>
            </p>
          )}
        </section>
        <section id="followers" aria-labelledby="followers-heading" className="mt-6">
          <h2 id="followers-heading" className={`mb-1 ${sectionHeading}`}>
            Followers
          </h2>
          {followerRows.length > 0 ? (
            <PeopleList people={followerRows} viewer={viewer} />
          ) : (
            <p className="text-sm text-gray-500">No one yet.</p>
          )}
        </section>
      </div>
    </Page>
  );
}
