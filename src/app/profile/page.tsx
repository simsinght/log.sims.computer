import { Suspense } from "react";
import Link from "next/link";
import type { Agent } from "@atproto/api";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import type { WatchlistShow } from "@/lib/atproto/records";
import { RECENT_ROW_LIMIT, type RecentSeason } from "@/lib/recentWatches";
import { favorites, recentSeasons, watchlist } from "@/lib/appview/readers";
import { PosterRowSection, type PosterRowItem } from "@/components/PosterRow";
import { episodeHref, seasonHref, showHref } from "@/lib/routes";
import type { Favorite } from "@/lib/favorites";
import {
  RecentRow,
  RowSkeleton,
  WatchlistRow,
  sectionHeading,
} from "@/components/ProfileRows";
import ProfileHeader, { profilePageClass } from "@/components/ProfileHeader";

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

// Shows as bare posters; a season or an episode gets one short caption line
// ("S2", "Specials", "S1E4") so it reads apart from the show itself.
function favoriteItem(f: Favorite): PosterRowItem {
  const title = f.title ?? "Untitled";
  const caption =
    f.season === null
      ? null
      : f.episode === null
        ? f.season === 0
          ? "Specials"
          : `S${f.season}`
        : `S${f.season}E${f.episode}`;
  return {
    key: f.rkey,
    href:
      f.season === null
        ? showHref(f.tmdbId)
        : f.episode === null
          ? seasonHref(f.tmdbId, f.season)
          : episodeHref(f.tmdbId, f.season, f.episode),
    posterUrl: f.posterUrl,
    label: caption ? `${title} ${caption}` : title,
    ...(caption
      ? { caption: <p className="truncate text-xs leading-4 text-gray-400">{caption}</p> }
      : {}),
  };
}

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
          <Favorites agent={agent} />
        </Suspense>
      </div>
    </div>
  );
}
