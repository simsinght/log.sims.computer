import { Suspense } from "react";
import Link from "next/link";
import type { Agent } from "@atproto/api";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/errors";
import type { WatchlistShow } from "@/lib/atproto/records";
import { RECENT_ROW_LIMIT, type RecentSeason } from "@/lib/recentWatches";
import { customLists, favoriteSections, recentSeasons, watchlist } from "@/lib/appview/readers";
import type { CustomList } from "@/lib/lists";
import ListTile from "@/components/ListTile";
import type { Favorite } from "@/lib/favorites";
import { listsHref } from "@/lib/routes";
import {
  CardRow,
  CardRowItem,
  FAVORITES_ROW_LIMIT,
  FavoritesSection,
  RecentRow,
  RowSkeleton,
  SeeAll,
  WatchlistRow,
} from "@/components/ProfileRows";
import { ownDisplayName } from "@/lib/displayNameServer";
import { ownNotesCount } from "@/lib/ownNotes";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";
import ProfileHeader, { profilePageClass } from "@/components/ProfileHeader";
import FollowCounts from "@/components/FollowCounts";
import { followersOf, ownFollowing } from "@/lib/social/follow";
import { Page } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";
import { HeldFallback } from "@/components/NavHold";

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

// Favorites, right under Recently watched (FavoritesSection: the kind the
// favorites page opens on, shows in the user's order, else seasons, else
// episodes; "See all" always: the page has every kind and Edit). Nothing
// while it loads: a placeholder would only flash.
async function Favorites({ agent }: { agent: Agent & { did: string } }) {
  let items: Favorite[] = [];
  try {
    const n = FAVORITES_ROW_LIMIT + 1;
    const s = await favoriteSections(agent, { show: n, season: n, episode: n });
    items = [...s.show.items, ...s.season.items, ...s.episode.items];
  } catch (err) {
    console.error("[profile] favorites failed; rendering none", {
      did: agent.did,
      ...errFields(err),
    });
  }
  return <FavoritesSection favorites={items} own seeAllHref="/profile/favorites" />;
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
    <CardRow>
      {lists.slice(0, ROW_LIMIT).map((list) => (
        <CardRowItem key={list.rkey}>
          <ListTile list={list} />
        </CardRowItem>
      ))}
    </CardRow>
    </section>
  );
}

// Notes: one plain row at the very bottom ("Notes  12 ›", the Settings
// "Find friends" row's look; its bottom margin clears the floating corner
// buttons) to every note (/profile/notes), counting what this sign-in can
// read. Nothing at all without a note, and nothing while it loads.
async function Notes({ agent, session }: { agent: Agent & { did: string }; session: AppSession }) {
  let count = 0;
  try {
    count = await ownNotesCount(agent, await resolveRouting(agent, session));
  } catch (err) {
    console.error("[profile] notes count failed; rendering none", errFields(err));
  }
  if (count === 0) return null;
  return (
    <Link
      href="/profile/notes"
      prefetch={false}
      className="mb-20 mt-8 flex min-h-11 items-center justify-between border-y border-gray-800/70 py-1 text-sm font-medium text-gray-200 transition-colors hover:text-white"
    >
      Notes
      <span className="flex items-center gap-1.5 text-gray-500">
        <span className="tabular-nums">{count}</span>
        <ChevronRightIcon className="h-4 w-4" />
      </span>
    </Link>
  );
}

// "Following 3 · Followers 2" right under the handle (the header's counts
// line), each only when above zero (nothing at all when both are zero),
// linking to the list (/profile/following: Following, Followers).
async function OwnCounts({ agent }: { agent: Agent & { did: string } }) {
  let following: string[] = [];
  try {
    following = await ownFollowing(agent);
  } catch {
    return null;
  }
  const followers = followersOf(agent.did);
  return (
    <FollowCounts
      parts={[
        { label: "Following", n: following.length, href: "/profile/following" },
        { label: "Followers", n: followers.length, href: "/profile/following#followers" },
      ]}
    />
  );
}

export default async function ProfilePage() {
  const agent = await requireAgent();
  const session = await getSession();
  const handle = session.handle ?? agent.did;
  // The tvlog display name (Settings), else the Bluesky one.
  const tvName = await ownDisplayName(agent);

  return (
    <Page>
      <div className={profilePageClass}>
        <ProfileHeader
          handle={handle}
          displayName={tvName ?? session.displayName}
          avatar={session.avatar}
          counts={
            <Suspense fallback={null}>
              <OwnCounts agent={agent} />
            </Suspense>
          }
        />

        <section aria-labelledby="recent-heading" className="mt-6 sm:mt-8">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="recent-heading" className={sectionHeading}>
              Recently watched
            </h2>
            <SeeAll href="/history" />
          </div>
          <Suspense fallback={<HeldFallback><RowSkeleton kind="recent" /></HeldFallback>}>
            <Recent agent={agent} session={session} />
          </Suspense>
        </section>

        <Suspense fallback={null}>
          <Favorites agent={agent} />
        </Suspense>

        <section aria-labelledby="watchlist-heading" className="mt-8">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="watchlist-heading" className={sectionHeading}>
              Watchlist
            </h2>
            <SeeAll href="/watchlist" />
          </div>
          <Suspense fallback={<HeldFallback><RowSkeleton kind="watchlist" /></HeldFallback>}>
            <Watchlist agent={agent} session={session} />
          </Suspense>
        </section>

        {/* Directly under Watchlist. */}
        <Suspense fallback={null}>
          <Lists agent={agent} />
        </Suspense>

        {/* Last on the page, below every section. */}
        <Suspense fallback={null}>
          <Notes agent={agent} session={session} />
        </Suspense>
      </div>
    </Page>
  );
}
