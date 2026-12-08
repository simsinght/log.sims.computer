import { Suspense } from "react";
import Link from "next/link";
import type { Agent } from "@atproto/api";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import type { WatchlistShow } from "@/lib/atproto/records";
import { RECENT_ROW_LIMIT, type RecentSeason } from "@/lib/recentWatches";
import { customLists, favorites, recentSeasons, watchlist } from "@/lib/appview/readers";
import type { CustomList } from "@/lib/lists";
import ListTile from "@/components/ListTile";
import { PosterRowSection, type PosterRowItem } from "@/components/PosterRow";
import { favoriteItem } from "@/components/favoriteItem";
import { listsHref } from "@/lib/routes";
import {
  RecentRow,
  RowEnd,
  RowSkeleton,
  WATCHLIST_CARD_WIDTH,
  WatchlistRow,
  rowClass,
  sectionHeading,
} from "@/components/ProfileRows";
import ProfileHeader, { profilePageClass } from "@/components/ProfileHeader";
import { followersOf, ownFollowing } from "@/lib/social/follow";
import { mutuals } from "@/lib/follows";

export const dynamic = "force-dynamic";

// Both rows read the PDS (and TMDB for the recent row), so each streams in
// behind its own Suspense boundary; the account header
// paints straight away from the session cookie. A failed read renders the
// row's empty line instead of throwing the page. Both rows stop at ROW_LIMIT
// cards; each heading's "See all" opens the full list (/history, /watchlist).
const ROW_LIMIT = RECENT_ROW_LIMIT;

async function Recent({ agent, session }: { agent: Agent & { did: string }; session: AppSession }) {
  let seasons: RecentSeason[] = [];
  try {
    const routing = await resolveRouting(agent, session);
    seasons = await recentSeasons(agent, routing, ROW_LIMIT);
  } catch (err) {
    console.error("[profile] recent watches failed; rendering empty", {
      did: agent.did,
      ...errFields(err),
    });
  }
  return <RecentRow seasons={seasons} />;
}

async function Watchlist({ agent, session }: { agent: Agent & { did: string }; session: AppSession }) {
  let shows: WatchlistShow[] = [];
  try {
    const routing = await resolveRouting(agent, session);
    shows = await watchlist(agent, routing);
  } catch (err) {
    console.error("[profile] watchlist failed; rendering empty", {
      did: agent.did,
      ...errFields(err),
    });
  }
  return <WatchlistRow shows={shows.slice(0, ROW_LIMIT)} />;
}

// Favorites past this many aren't shown (the row scrolls; nobody keeps more).
const FAVORITES_LIMIT = 60;

// Nothing at all when there are none, and nothing while it loads: most
// accounts have none, and a placeholder would only flash.
async function Favorites({ agent }: { agent: Agent & { did: string } }) {
  let items: PosterRowItem[] = [];
  try {
    items = (await favorites(agent)).slice(0, FAVORITES_LIMIT).map(favoriteItem);
  } catch (err) {
    console.error("[profile] favorites failed; rendering none", {
      did: agent.did,
      ...errFields(err),
    });
  }
  return (
    <PosterRowSection
      id="favorites"
      heading="Favorites"
      items={items}
      eager={0}
      className="mt-8"
    />
  );
}

// The Lists row: each custom list as a small poster stack with its name and
// count, in the same 96px cards and scroller as the Watchlist row. The
// The whole section is hidden with no lists; the first list is made from a
// show page.
async function Lists({ agent }: { agent: Agent & { did: string } }) {
  let lists: CustomList[] = [];
  try {
    lists = await customLists(agent);
  } catch (err) {
    console.error("[profile] lists failed; rendering none", {
      did: agent.did,
      ...errFields(err),
    });
  }
  // Nothing at all with no lists (like Favorites): the first list is made
  // from a show page's add-to-list sheet.
  if (lists.length === 0) return null;
  return (
    <section aria-labelledby="lists-heading" className="mt-8">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="lists-heading" className={sectionHeading}>
          Lists
        </h2>
        <SeeAll href={listsHref()} />
      </div>
    <ul className={rowClass}>
      {lists.slice(0, ROW_LIMIT).map((list) => (
        <li key={list.rkey} className={`${WATCHLIST_CARD_WIDTH} shrink-0 snap-start`}>
          <ListTile list={list} />
        </li>
      ))}
      <RowEnd />
    </ul>
    </section>
  );
}

// "Following 3 · Friends 1" under the header, each only when above zero
// (nothing at all for someone who follows no one on tvlog), linking to the
// list. Friends = you follow each other.
async function FollowCounts({ agent }: { agent: Agent & { did: string } }) {
  let following: string[] = [];
  try {
    following = await ownFollowing(agent);
  } catch {
    return null;
  }
  if (following.length === 0) return null;
  const friends = mutuals(following, followersOf(agent.did)).length;
  const n = (v: number) => <span className="font-semibold text-gray-200">{v.toLocaleString("en-US")}</span>;
  return (
    <p className="mt-3 text-center text-sm text-gray-400">
      <Link href="/profile/following" prefetch={false} className="hover:text-gray-200">
        Following {n(following.length)}
      </Link>
      {friends > 0 && (
        <>
          <span aria-hidden> · </span>
          <Link href="/profile/following#friends" prefetch={false} className="hover:text-gray-200">
            Friends {n(friends)}
          </Link>
        </>
      )}
    </p>
  );
}

function SeeAll({ href }: { href: string }) {
  return (
    <Link
      href={href}
      className="-my-3 flex min-h-11 items-center px-1 text-sm font-medium text-gray-300 transition-colors hover:text-white"
    >
      See all
    </Link>
  );
}

export default async function ProfilePage() {
  const agent = await requireAgent();
  const session = await getSession();
  const handle = session.handle ?? agent.did;

  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className={profilePageClass}>
        <ProfileHeader
          handle={handle}
          displayName={session.displayName}
          avatar={session.avatar}
        />
        <Suspense fallback={null}>
          <FollowCounts agent={agent} />
        </Suspense>

        <section aria-labelledby="recent-heading" className="mt-6 sm:mt-8">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="recent-heading" className={sectionHeading}>
              Recently watched
            </h2>
            <SeeAll href="/history" />
          </div>
          <Suspense fallback={<RowSkeleton kind="recent" />}>
            <Recent agent={agent} session={session} />
          </Suspense>
        </section>

        <section aria-labelledby="watchlist-heading" className="mt-8">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="watchlist-heading" className={sectionHeading}>
              Watchlist
            </h2>
            <SeeAll href="/watchlist" />
          </div>
          <Suspense fallback={<RowSkeleton kind="watchlist" />}>
            <Watchlist agent={agent} session={session} />
          </Suspense>
        </section>

        <Suspense fallback={null}>
          <Lists agent={agent} />
        </Suspense>

        <Suspense fallback={null}>
          <Favorites agent={agent} />
        </Suspense>
      </div>
    </div>
  );
}
