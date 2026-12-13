import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { followersOf, ownFollowing, theirFollowing } from "@/lib/social/follow";
import { peopleFor } from "@/lib/social/people";
import { memberDisplayName } from "@/lib/displayNameServer";
import { personFollowingHref } from "@/lib/routes";
import PeopleList from "@/components/PeopleList";
import { Page, PageTitle } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";
import { handleAsName } from "@/lib/displayName";

export const dynamic = "force-dynamic";

// Someone else's follows on tvlog, read-only (from "Following N · Followers
// N" on their profile): whom they follow, then who follows them. Each row
// shows how YOU stand with that person (Follow / Following / Friends,
// "Follows you"), as in Find friends. Their following: the index, else one
// bounded read of their repo; their followers: the index.
const MAX_PEOPLE = 200;

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="mt-6 text-sm text-gray-500">{children}</p>;
}

export default async function PersonFollowingPage({ params }: { params: Promise<{ actor: string }> }) {
  const agent = await requireAgent();
  const viewer = agent.did;
  const raw = (await params).actor;
  const input = parseActor(raw);
  let actor: Actor | null = null;
  if (input) {
    try {
      actor = await resolveActor(input);
    } catch {
      actor = null;
    }
  }
  if (!actor) {
    return (
      <Page>
        <div className="container mx-auto max-w-2xl px-4 pb-12 pt-8">
          <Quiet>Account not found.</Quiet>
        </div>
      </Page>
    );
  }
  if (actor.did === viewer) redirect("/profile/following");
  const canonical = actor.handle ?? actor.did;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // parseActor accepted it
  }
  if (decoded !== canonical) redirect(personFollowingHref(canonical));
  const name = memberDisplayName(actor.did) ?? actor.displayName ?? handleAsName(actor.handle) ?? "This account";

  const [theirs, mine] = await Promise.all([theirFollowing(actor.did), ownFollowing(agent)]);
  const followers = followersOf(actor.did);
  const rel = { following: new Set(mine), followers: new Set(followersOf(viewer)) };
  const [followingRows, followerRows] = await Promise.all([
    peopleFor(theirs ?? [], rel, MAX_PEOPLE),
    peopleFor(followers, rel, MAX_PEOPLE),
  ]);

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
            <p className="text-sm text-gray-500">{theirs === null ? "Couldn't load this right now." : "No one yet."}</p>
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
