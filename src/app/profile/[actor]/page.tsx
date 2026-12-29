import { Suspense } from "react";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { personView } from "@/lib/social/person";
import { followersOf, followState, theirFollowing } from "@/lib/social/follow";
import FollowCounts from "@/components/FollowCounts";
import FollowButton from "@/components/FollowButton";
import { personFollowingHref, personHistoryHref, personListHref, profileHref } from "@/lib/routes";
import { getSession } from "@/lib/session";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { friendsListsFor } from "@/lib/friendsLists";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import ListTile from "@/components/ListTile";
import { memberDisplayName } from "@/lib/displayNameServer";
import {
  CardRow,
  CardRowItem,
  FavoritesSection,
  RecentRow,
  RowSkeleton,
  SeeAll,
} from "@/components/ProfileRows";
import ProfileHeader, { profilePageClass } from "@/components/ProfileHeader";
import { Page } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";
import { handleAsName } from "@/lib/displayName";
import { HeldFallback } from "@/components/NavHold";
import ProfileNotesRow from "@/components/ProfileNotesRow";
import { authorNotesCount } from "@/lib/authorNotes";

export const dynamic = "force-dynamic";

// Someone else's profile: what they have made public on tvlog (their recent
// watches, favorites and lists, in that order; src/lib/social/person.ts),
// read-only; for their tvlog mutual, their Friends lists after the public
// ones; last, the Notes row to the notes this viewer may see, as on your
// own. Each list opens read-only at /profile/<handle>/lists/<rkey>.
// Signed-in viewers (the middleware's gate; signed out, the preview shell's
// PublicProfileView). /profile/<your handle> is
// /profile; a DID or a differently-cased handle redirects to the handle.

const LISTS_LIMIT = 12;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <Page>
      <div className={profilePageClass}>{children}</div>
    </Page>
  );
}

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="mt-10 text-center text-sm text-gray-500">{children}</p>;
}

// The small Follow control beside Share, once the follow state is known
// (the index, or one bounded read of their follows): Follow / Following /
// Friends (you follow each other).
async function Follow({ agent, actor, name }: { agent: Awaited<ReturnType<typeof requireAgent>>; actor: Actor; name: string }) {
  const state = await followState(agent, actor.did);
  return (
    <FollowButton
      subject={actor.did}
      viewer={agent.did}
      initialFollowing={state.iFollow}
      followsYou={state.followsMe}
      name={name}
      header
    />
  );
}

// "Following N · Followers N" under their handle (each only when above
// zero), linking to /profile/<handle>/following. ("Follows you" sits under
// the Follow chip.)
// Following: the index when it holds them, else one bounded read of their
// follows (absent when that fails). Followers: the index (see
// docs/activity.md, "Follows on the network feed": who can be missing).
async function Counts({ actor, canonical }: { actor: Actor; canonical: string }) {
  const following = await theirFollowing(actor.did);
  const href = personFollowingHref(canonical);
  return (
    <FollowCounts
      parts={[
        { label: "Following", n: following?.length ?? 0, href },
        { label: "Followers", n: followersOf(actor.did).length, href: `${href}#followers` },
      ]}
    />
  );
}

type Viewer = Awaited<ReturnType<typeof requireAgent>>;

// Their Notes row, last on the page as on your own profile: the notes this
// viewer may see (src/lib/authorNotes.ts: public, and friends-only for a
// current mutual whose sign-in reads friends spaces; never private). The
// index only, no note text (no network read, but the viewer's cached
// friends-route check for a mutual with friends-only notes); nothing while
// it loads, nothing at zero. Its own boundary: it never waits on Sections.
async function Notes({ viewer, actor, canonical }: { viewer: Viewer; actor: Actor; canonical: string }) {
  const n = await authorNotesCount({ agent: viewer, session: await getSession() }, actor.did);
  return <ProfileNotesRow count={n} href={`${profileHref(canonical)}/notes`} />;
}

// Their Friends lists (src/lib/friendsLists.ts), for a viewer who is their
// tvlog mutual: read from their friends space with the viewer's own
// credential, within the render budget; nothing at all otherwise (not
// mutuals, a sign-in that can't read friends spaces, slow, failed).
async function friendsLists(viewer: Viewer, author: string) {
  const access = (await friendsRouteFor(viewer, await getSession()))?.access;
  return friendsListsFor({ agent: viewer, viewer: viewer.did, author, access });
}

function ListItems({ lists, canonical }: { lists: Awaited<ReturnType<typeof friendsLists>>; canonical: string }) {
  return (
    <>
      {lists.slice(0, LISTS_LIMIT).map((list) => (
        <CardRowItem key={list.rkey}>
          <ListTile list={list} href={personListHref(canonical, list.rkey)} />
        </CardRowItem>
      ))}
    </>
  );
}

// After their public lists, in the same row.
async function FriendsListItems({ viewer, author, canonical }: { viewer: Viewer; author: string; canonical: string }) {
  return <ListItems lists={await friendsLists(viewer, author)} canonical={canonical} />;
}

// No public lists: a Lists section of their Friends lists only, when there are any.
async function FriendsListsSection({ viewer, author, canonical }: { viewer: Viewer; author: string; canonical: string }) {
  const lists = await friendsLists(viewer, author);
  if (lists.length === 0) return null;
  return (
    <section aria-labelledby="lists-heading" className="mt-8">
      <h2 id="lists-heading" className={`mb-3 ${sectionHeading}`}>
        Lists
      </h2>
      <CardRow>
        <ListItems lists={lists} canonical={canonical} />
      </CardRow>
    </section>
  );
}

async function Sections({ viewer, actor, canonical }: { viewer: Viewer; actor: Actor; canonical: string }) {
  const r = await personView(actor.did);
  if (!r.ok) {
    return <Quiet>{r.reason === "slow-down" ? SLOW_DOWN_MESSAGE : "Couldn't load this profile. Try again in a moment."}</Quiet>;
  }
  const { recent, lists, favorites, history } = r.view;
  const friendsOnly = (
    <Suspense fallback={null}>
      <FriendsListsSection viewer={viewer} author={actor.did} canonical={canonical} />
    </Suspense>
  );
  if (recent.length === 0 && lists.length === 0 && favorites.length === 0) {
    return (
      <>
        <Quiet>Nothing logged yet.</Quiet>
        {friendsOnly}
      </>
    );
  }
  return (
    <>
      {recent.length > 0 && (
        <section aria-labelledby="recent-heading" className="mt-6 sm:mt-8">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="recent-heading" className={sectionHeading}>
              Recently watched
            </h2>
            {/* Their whole public history, newest first (when it has rows: a
                season or show log is a card here but no History row). */}
            {history && <SeeAll href={personHistoryHref(canonical)} />}
          </div>
          <RecentRow seasons={recent} />
        </section>
      )}
      <FavoritesSection favorites={favorites} seeAllHref={`${profileHref(canonical)}/favorites`} />
      {lists.length > 0 ? (
        <section aria-labelledby="lists-heading" className="mt-8">
          <h2 id="lists-heading" className={`mb-3 ${sectionHeading}`}>
            Lists
          </h2>
          <CardRow>
            <ListItems lists={lists} canonical={canonical} />
            <Suspense fallback={null}>
              <FriendsListItems viewer={viewer} author={actor.did} canonical={canonical} />
            </Suspense>
          </CardRow>
        </section>
      ) : (
        friendsOnly
      )}
    </>
  );
}

export default async function PersonPage({ params }: { params: Promise<{ actor: string }> }) {
  const agent = await requireAgent();
  const raw = (await params).actor;
  const input = parseActor(raw);
  let actor: Actor | null = null;
  let failed = false;
  if (input) {
    try {
      actor = await resolveActor(input);
    } catch {
      failed = true;
    }
  }
  if (!actor) {
    return (
      <Shell>
        <Quiet>{failed ? "Couldn't look this account up. Try again in a moment." : "Account not found."}</Quiet>
      </Shell>
    );
  }
  if (actor.did === agent.did) redirect("/profile");
  // One URL per person: the handle when there is a verified one.
  const canonical = actor.handle ?? actor.did;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // parseActor accepted it, so this can't happen
  }
  if (decoded !== canonical) redirect(profileHref(canonical));
  // Their tvlog display name (the directory), else Bluesky's, else the handle.
  const tvName = memberDisplayName(actor.did);
  const name = tvName ?? actor.displayName ?? handleAsName(actor.handle) ?? "this account";

  return (
    <Shell>
      <ProfileHeader
        handle={actor.handle ?? actor.did}
        displayName={tvName ?? actor.displayName ?? undefined}
        avatar={actor.avatar ?? undefined}
        sharePath={profileHref(canonical)}
        readOnly
        counts={
          <Suspense fallback={null}>
            <Counts actor={actor} canonical={canonical} />
          </Suspense>
        }
        action={
          <Suspense fallback={null}>
            <Follow agent={agent} actor={actor} name={name} />
          </Suspense>
        }
      />
      {/* The Follow control's sign-in / error line, when there is one. */}
      <div id="follow-note" className="mt-2 text-center empty:hidden" />
      <Suspense fallback={<HeldFallback><SectionsSkeleton /></HeldFallback>}>
        <Sections viewer={agent} actor={actor} canonical={canonical} />
      </Suspense>
      {/* Last on the page, below every section. */}
      <Suspense fallback={null}>
        <Notes viewer={agent} actor={actor} canonical={canonical} />
      </Suspense>
    </Shell>
  );
}

function SectionsSkeleton() {
  return (
    <section className="mt-6 sm:mt-8" aria-hidden>
      <h2 className={`mb-3 ${sectionHeading}`}>Recently watched</h2>
      <RowSkeleton kind="recent" />
    </section>
  );
}
