import { redirect } from "next/navigation";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/errors";
import type { WatchingResult } from "@/lib/watching";
import { popfeedHomePending, watching as readWatching } from "@/lib/appview/readers";
import { knownHomeLogo, peekShowLogo } from "@/lib/showLogo";
import { HomeLogos } from "@/components/HomeLogos";
import type { WatchingShow } from "@/lib/watching";
import Watching from "@/components/Watching";
import DiscoverRow from "@/components/DiscoverRow";
import FriendsRow, { type FriendsRowEntry } from "@/components/FriendsRow";
import HomeFreshness from "@/components/HomeFreshness";
import PullToRefresh from "@/components/PullToRefresh";
import { notificationsStamp } from "@/lib/notifications/server";
import {
  friendsRowFor,
  suggestionsFor,
  type HomeRowItem,
  type Suggestion,
} from "@/lib/friends/server";
import { getTrendingTv } from "@/lib/tmdb";
import { DISCOVER_WAIT_MS, activityRowShows, trendingWithin, type DiscoverItem } from "@/lib/discover";
import { discoverRowFor } from "@/lib/discoverServer";
import type { RecordRouting } from "@/lib/atproto/routing";
import { hasDid } from "@/lib/authedAgent";
import SignInScreen, { type SearchParams } from "@/app/login/SignInScreen";

export const dynamic = "force-dynamic";

function withActivityLogo(item: HomeRowItem): FriendsRowEntry {
  const logo = peekShowLogo(item.kind === "favorite" ? item.subject.tmdbId : item.tmdbId);
  return logo ? { ...item, logo } : item;
}

function withLogo(show: WatchingShow): WatchingShow {
  const logo = peekShowLogo(show.tmdbId);
  return logo ? { ...show, logo } : show;
}

export default async function Home({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const session = await getSession();
  // Signed out, "/" is the sign-in screen (so an icon saved from it launches
  // here, and signed in, home).
  if (!session.did) return <SignInScreen searchParams={await searchParams} />;
  // The account's first sign-in here: the welcome, once (src/lib/welcome.ts).
  if (session.welcome) redirect("/api/welcome/start");

  // Started first, so it runs alongside everything below; bounded, so a slow
  // or failing TMDB never holds the page up (the row is just left out).
  const trending = trendingWithin(getTrendingTv(), DISCOVER_WAIT_MS, (err) =>
    console.warn("[home] trending unavailable; no Discover row", errFields(err)),
  );

  // The Activity row (the viewer's tvlog follows' activity, after round
  // tiles of suggested people): local queries (plus cached show details),
  // bounded the same way; never a per-person network call. Bluesky follows
  // are read only for a viewer who opted in (Settings → Find friends).
  // The notifications stamp first: read before the rows, so anything newer
  // the bell sees later is surely missing from them (HomeFreshness then
  // refreshes the page; at worst once for nothing).
  const notifyStamp = notificationsStamp(session.did);
  const renderedAt = Date.now();
  const friends = friendsRowFor(session.did);
  const people = suggestionsFor(session.did);

  // A cookie the server can no longer back (OAuth store wiped by a restart):
  // clear it and go to sign-in, rather than a landing page under a stale header.
  const agent = await getAuthedAgent().catch(() => null);
  if (!hasDid(agent)) redirect("/api/auth/expired");

  let watching: WatchingResult = { shows: [], inProgressCount: 0, recentCount: 0 };
  let routing: RecordRouting | undefined;
  try {
    routing = await resolveRouting(agent, session);
    watching = await readWatching(agent, routing);
    // Title logos already known here (a Map lookup); unknown ones are picked
    // in the background for a later view, never waited for.
    watching = { ...watching, shows: watching.shows.map((s) => withLogo(s)) };
  } catch (err) {
    console.error("[home] watching failed; rendering empty", {
      ...errFields(err),
    });
    watching = { shows: [], inProgressCount: 0, recentCount: 0 };
  }
  // The account's first Popfeed snapshot is still being built (it has
  // Popfeed records): Next up shows as loading, and the page refreshes
  // itself once a few seconds on (HomeFreshness). Map lookups, no network.
  const sourcesPending = popfeedHomePending(agent.did);

  // The personal mix (lib/discoverServer): cached per viewer, bounded by its
  // own small time budget, the trending row whenever it can't do better.
  // It leaves out the shows on the Activity row's cards below it (the same
  // result the page renders, so the two never disagree).
  const activity = await friends;
  const discover = await discoverRowFor({
    did: agent.did,
    handle: session.handle,
    routing,
    known: watching.knownTmdbIds ?? [],
    onGrid: watching.shows.map((s) => s.tmdbId),
    watchlist: watching.watchlistTmdbIds,
    bumped: watching.bumpedTmdbIds,
    activity: activityRowShows(activity),
    trending,
  });

  return (
    <>
      <HomeFreshness stamp={notifyStamp} renderedAt={renderedAt} sourcesPending={sourcesPending} />
      {/* For the service worker: this home is never opened early from its
          saved copy (public/sw.js HOME_PENDING). */}
      {sourcesPending && <div id="tvlog-home-pending" hidden />}
      <PullToRefresh>
        <HomeView watching={watching} discover={discover} friends={activity} people={await people} sourcesPending={sourcesPending} />
      </PullToRefresh>
    </>
  );
}

function HomeView({
  watching,
  discover,
  friends,
  people,
  sourcesPending,
}: {
  watching: WatchingResult;
  discover: DiscoverItem[];
  friends: HomeRowItem[];
  people: Suggestion[];
  sourcesPending: boolean;
}) {
  // Under Discover: the one social row (suggested people first, then the
  // activity of people followed); at the top when there is no Discover row.
  const social =
    friends.length > 0 || people.length > 0 ? (
      <FriendsRow
        key="activity"
        // Title logos already known here (a Map lookup, as Next up's).
        items={friends.map(withActivityLogo)}
        people={people}
        first={discover.length === 0}
        known={watching.knownTmdbIds}
      />
    ) : null;
  // Tiles whose logo was still being picked as this rendered: the client
  // asks for them once the picks have had time (HomeLogos).
  const pending = [
    ...new Set([
      ...watching.shows.map((s) => s.tmdbId),
      ...friends.map((f) => (f.kind === "favorite" ? f.subject.tmdbId : f.tmdbId)),
    ]),
  ].filter((id) => knownHomeLogo(id) === undefined);
  return (
    <HomeLogos pending={pending}>
      <Watching
        shows={watching.shows}
        inProgressCount={watching.inProgressCount}
        recentCount={watching.recentCount}
        // Unknown (the read failed): no Trakt pointer, no watchlist pointer.
        hasLogs={watching.hasLogs ?? true}
        hasWatchlist={watching.hasWatchlist ?? false}
        sourcesPending={sourcesPending}
        discover={discover.length > 0 ? <DiscoverRow key="discover" shows={discover} /> : null}
        friends={social}
      />
    </HomeLogos>
  );
}
