import Link from "next/link";
import { requireAgent } from "@/lib/requireAuth";
import { followersOf, ownFollowing } from "@/lib/social/follow";
import { mutuals } from "@/lib/follows";
import { peopleFor } from "@/lib/social/people";
import PeopleList from "@/components/PeopleList";
import { sectionHeading } from "@/components/ProfileRows";

export const dynamic = "force-dynamic";

// Who you follow on tvlog (from /profile's "Following N · Friends N"):
// friends (you follow each other) first, then the rest.
const MAX_PEOPLE = 200;

export default async function FollowingPage() {
  const agent = await requireAgent();
  const viewer = agent.did;
  const mine = await ownFollowing(agent);
  const followers = followersOf(viewer);
  const friends = mutuals(mine, followers);
  const friendSet = new Set(friends);
  const rel = { following: new Set(mine), followers: new Set(followers) };
  const [friendRows, otherRows] = await Promise.all([
    peopleFor(friends, rel, MAX_PEOPLE),
    peopleFor(mine.filter((d) => !friendSet.has(d)), rel, MAX_PEOPLE),
  ]);

  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
        <h1 className="text-3xl font-bold tracking-tight">Following</h1>
        {mine.length === 0 ? (
          <p className="mt-6 text-sm text-gray-500">
            You don&apos;t follow anyone on tvlog yet.{" "}
            <Link href="/settings/friends" className="text-gray-300 hover:text-white">
              Find friends
            </Link>
          </p>
        ) : (
          <>
            {friendRows.length > 0 && (
              <section id="friends" aria-labelledby="friends-heading" className="mt-6">
                <h2 id="friends-heading" className={`mb-1 ${sectionHeading}`}>
                  Friends
                </h2>
                <PeopleList people={friendRows} viewer={viewer} />
              </section>
            )}
            {otherRows.length > 0 && (
              <section aria-labelledby="following-heading" className="mt-6">
                {friendRows.length > 0 && (
                  <h2 id="following-heading" className={`mb-1 ${sectionHeading}`}>
                    Following
                  </h2>
                )}
                <PeopleList people={otherRows} viewer={viewer} />
              </section>
            )}
          </>
        )}
      </div>
    </div>
  );
}
