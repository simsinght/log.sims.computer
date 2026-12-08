import { Suspense } from "react";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { personView } from "@/lib/social/person";
import { followState } from "@/lib/social/follow";
import FollowButton from "@/components/FollowButton";
import { profileHref } from "@/lib/routes";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import ListTile from "@/components/ListTile";
import { memberDisplayName } from "@/lib/displayNameServer";
import {
  FavoritesSection,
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
// watches, favorites and lists, in that order; src/lib/social/person.ts),
// read-only.
// Signed-in viewers only (the middleware's gate). /profile/<your handle> is
// /profile; a DID or a differently-cased handle redirects to the handle.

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
async function Follow({ agent, actor, name }: { agent: Awaited<ReturnType<typeof requireAgent>>; actor: Actor; name: string }) {
  const state = await followState(agent, actor.did);
  return (
    <div className="mt-4 sm:mt-5">
      <FollowButton
        subject={actor.did}
        viewer={agent.did}
        initialFollowing={state.iFollow}
        followsYou={state.followsMe}
        name={name}
      />
    </div>
  );
}

async function Sections({ actor, canonical }: { actor: Actor; canonical: string }) {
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
      <FavoritesSection favorites={favorites} seeAllHref={`${profileHref(canonical)}/favorites`} />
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
  const name = tvName ?? actor.displayName ?? actor.handle ?? "this account";

  return (
    <Shell>
      <ProfileHeader
        handle={actor.handle ?? actor.did}
        displayName={tvName ?? actor.displayName ?? undefined}
        avatar={actor.avatar ?? undefined}
        sharePath={profileHref(canonical)}
        readOnly
      />
      <Suspense fallback={<div className="mt-4 h-8 sm:mt-5" />}>
        <Follow agent={agent} actor={actor} name={name} />
      </Suspense>
      <Suspense fallback={<SectionsSkeleton />}>
        <Sections actor={actor} canonical={canonical} />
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
