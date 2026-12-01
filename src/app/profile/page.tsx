import { Suspense } from "react";
import Link from "next/link";
import type { Agent } from "@atproto/api";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import { listWatchlist, type WatchlistShow } from "@/lib/atproto/records";
import {
  RECENT_ROW_LIMIT,
  getRecentSeasons,
  type RecentSeason,
} from "@/lib/recentWatches";
import {
  RecentRow,
  RowSkeleton,
  WatchlistRow,
  sectionHeading,
} from "@/components/ProfileRows";
import SignOutButton from "@/components/SignOutButton";
import ProfileHeader, { profilePageClass } from "@/components/ProfileHeader";

export const dynamic = "force-dynamic";

// Both rows read the PDS (and TMDB for the recent row), so each streams in
// behind its own Suspense boundary; the account header and the menu rows
// paint straight away from the session cookie. A failed read renders the
// row's empty line instead of throwing the page. Both rows stop at ROW_LIMIT
// cards; each heading's "See all" opens the full list (/history, /watchlist).
const ROW_LIMIT = RECENT_ROW_LIMIT;

async function Recent({ agent, session }: { agent: Agent & { did: string }; session: AppSession }) {
  let seasons: RecentSeason[] = [];
  try {
    const routing = await resolveRouting(agent, session);
    seasons = await getRecentSeasons(agent, agent.did, routing.diary, ROW_LIMIT);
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
    shows = await listWatchlist(agent, agent.did, routing.watchlist);
  } catch (err) {
    console.error("[profile] watchlist failed; rendering empty", {
      did: agent.did,
      ...errFields(err),
    });
  }
  return <WatchlistRow shows={shows.slice(0, ROW_LIMIT)} />;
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

const menuRow =
  "flex min-h-12 w-full items-center justify-between px-4 text-left text-base text-gray-200 transition-colors hover:bg-gray-800 disabled:opacity-60";

function Chevron() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4 text-gray-600"
      aria-hidden="true"
    >
      <path d="m9 6 6 6-6 6" />
    </svg>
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

        <nav
          aria-label="Account"
          className="mt-10 divide-y divide-gray-800 overflow-hidden rounded-lg border border-gray-800 bg-[#141414]"
        >
          <Link href="/settings" className={menuRow}>
            Settings
            <Chevron />
          </Link>
          <SignOutButton className={menuRow} />
        </nav>
      </div>
    </div>
  );
}
