import { Suspense } from "react";
import Link from "next/link";
import type { Agent } from "@atproto/api";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/errors";
import type { WatchlistShow } from "@/lib/atproto/records";
import { RECENT_ROW_LIMIT, type RecentSeason } from "@/lib/recentWatches";
import { customLists, favorites, recentSeasons, watchlist } from "@/lib/appview/readers";
import type { CustomList } from "@/lib/lists";
import ListTile from "@/components/ListTile";
import type { Favorite } from "@/lib/favorites";
import { listsHref } from "@/lib/routes";
import {
  CardRow,
  CardRowItem,
  FavoritesSection,
  RecentRow,
  RowSkeleton,
  SeeAll,
  WatchlistRow,
} from "@/components/ProfileRows";
import { ownDisplayName } from "@/lib/displayNameServer";
import { ownNotesSummary } from "@/lib/ownNotes";
import { noteHomeLabel } from "@/lib/ownNotesCore";
import ProfileHeader, { profilePageClass } from "@/components/ProfileHeader";
import FollowCounts from "@/components/FollowCounts";
import { followersOf, ownFollowing } from "@/lib/social/follow";
import { Page } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";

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

// Favorites, right under Recently watched (FavoritesSection: the same cards,
// newest first, "See all" past a row). Nothing at all when there are none,
// and nothing while it loads: most accounts have none, and a placeholder
// would only flash.
async function Favorites({ agent }: { agent: Agent & { did: string } }) {
  let items: Favorite[] = [];
  try {
    items = await favorites(agent);
  } catch (err) {
    console.error("[profile] favorites failed; rendering none", {
      did: agent.did,
      ...errFields(err),
    });
  }
  return <FavoritesSection favorites={items} seeAllHref="/profile/favorites" />;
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

// Notes: the newest note under the heading, "See all" to every note
// (/profile/notes). Nothing at all without a note, and nothing while it
// loads (like Favorites and Lists).
async function Notes({ agent, session }: { agent: Agent & { did: string }; session: AppSession }) {
  let summary: Awaited<ReturnType<typeof ownNotesSummary>> = null;
  try {
    summary = await ownNotesSummary(agent, await resolveRouting(agent, session));
  } catch (err) {
    console.error("[profile] notes failed; rendering none", errFields(err));
  }
  if (!summary) return null;
  const latest = summary.latest;
  const label = latest ? noteHomeLabel(latest.home) : null;
  return (
    <section aria-labelledby="notes-heading" className="mt-8">
      <div className="mb-2 flex items-center justify-between">
        <h2 id="notes-heading" className={sectionHeading}>
          Notes
        </h2>
        <SeeAll href="/profile/notes" />
      </div>
      {latest?.note && (
        <Link href="/profile/notes" prefetch={false} className="block transition-opacity active:opacity-60">
          <p className="truncate text-xs text-gray-500">
            {[latest.title, latest.episodeLine.split(" · ")[0], label].filter(Boolean).join(" · ")}
          </p>
          <p className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-gray-300">
            {latest.note}
          </p>
        </Link>
      )}
    </section>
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
          <Suspense fallback={<RowSkeleton kind="recent" />}>
            <Recent agent={agent} session={session} />
          </Suspense>
        </section>

        <Suspense fallback={null}>
          <Favorites agent={agent} />
        </Suspense>

        <Suspense fallback={null}>
          <Lists agent={agent} />
        </Suspense>

        <Suspense fallback={null}>
          <Notes agent={agent} session={session} />
        </Suspense>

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
      </div>
    </Page>
  );
}
