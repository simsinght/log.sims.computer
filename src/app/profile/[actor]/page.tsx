import { Suspense } from "react";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { personView } from "@/lib/social/person";
import { followState } from "@/lib/social/follow";
import FollowButton from "@/components/FollowButton";
import { favoriteItem } from "@/components/favoriteItem";
import { profileHref } from "@/lib/routes";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import ListTile from "@/components/ListTile";
import { PosterRowSection } from "@/components/PosterRow";
import {
  RecentRow,
  RowEnd,
  RowSkeleton,
  WATCHLIST_CARD_WIDTH,
  rowClass,
  sectionHeading,
} from "@/components/ProfileRows";
import ProfileHeader, { profilePageClass } from "@/components/ProfileHeader";

export const dynamic = "force-dynamic";

// Someone else's profile: what they have made public on tvlog (their recent
// watches, lists and favorites; src/lib/social/person.ts), read-only.
// Signed-in viewers only (the middleware's gate). /profile/<your handle> is
// /profile; a DID or a differently-cased handle redirects to the handle.

const FAVORITES_LIMIT = 60;
const LISTS_LIMIT = 12;

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className={profilePageClass}>{children}</div>
    </div>
  );
}

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="mt-10 text-center text-sm text-gray-500">{children}</p>;
}

// The Follow button under the header, once the follow state is known (the
// index, or one bounded read of their follows); a same-height gap until then.
async function Follow({ agent, actor }: { agent: Awaited<ReturnType<typeof requireAgent>>; actor: Actor }) {
  const state = await followState(agent, actor.did);
  return (
    <div className="mt-4 sm:mt-5">
      <FollowButton
        subject={actor.did}
        viewer={agent.did}
        initialFollowing={state.iFollow}
        followsYou={state.followsMe}
        name={actor.displayName ?? actor.handle ?? "this account"}
      />
    </div>
  );
}

async function Sections({ actor }: { actor: Actor }) {
  const r = await personView(actor.did);
  if (!r.ok) {
    return <Quiet>{r.reason === "slow-down" ? SLOW_DOWN_MESSAGE : "Couldn't load this profile. Try again in a moment."}</Quiet>;
  }
  const { recent, lists, favorites } = r.view;
  if (recent.length === 0 && lists.length === 0 && favorites.length === 0) {
    return <Quiet>Nothing logged yet.</Quiet>;
  }
  return (
    <>
      {recent.length > 0 && (
        <section aria-labelledby="recent-heading" className="mt-6 sm:mt-8">
          <h2 id="recent-heading" className={`mb-3 ${sectionHeading}`}>
            Recently watched
          </h2>
          <RecentRow seasons={recent} />
        </section>
      )}
      {lists.length > 0 && (
        <section aria-labelledby="lists-heading" className="mt-8">
          <h2 id="lists-heading" className={`mb-3 ${sectionHeading}`}>
            Lists
          </h2>
          <ul className={rowClass}>
            {lists.slice(0, LISTS_LIMIT).map((list) => (
              <li key={list.rkey} className={`${WATCHLIST_CARD_WIDTH} shrink-0 snap-start`}>
                <ListTile list={list} linked={false} />
              </li>
            ))}
            <RowEnd />
          </ul>
        </section>
      )}
      <PosterRowSection
        id="favorites"
        heading="Favorites"
        items={favorites.slice(0, FAVORITES_LIMIT).map(favoriteItem)}
        eager={0}
        className="mt-8"
      />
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

  return (
    <Shell>
      <ProfileHeader
        handle={actor.handle ?? actor.did}
        displayName={actor.displayName ?? undefined}
        avatar={actor.avatar ?? undefined}
        sharePath={profileHref(canonical)}
        readOnly
      />
      <Suspense fallback={<div className="mt-4 h-8 sm:mt-5" />}>
        <Follow agent={agent} actor={actor} />
      </Suspense>
      <Suspense fallback={<SectionsSkeleton />}>
        <Sections actor={actor} />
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
