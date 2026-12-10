import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { TAGLINE } from "@/lib/siteCopy";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/errors";
import type { WatchingResult } from "@/lib/watching";
import { watching as readWatching } from "@/lib/appview/readers";
import Watching from "@/components/Watching";
import DiscoverRow from "@/components/DiscoverRow";
import FriendsRow from "@/components/FriendsRow";
import { FollowAllLine } from "@/components/BlueskySuggest";
import {
  blueskySuggestState,
  friendsRowFor,
  suggestionsFor,
  type FriendsRowItem,
  type Suggestion,
} from "@/lib/friends/server";
import { getTrendingTv } from "@/lib/tmdb";
import {
  DISCOVER_WAIT_MS,
  pickDiscover,
  trendingWithin,
  type TrendingShow,
} from "@/lib/discover";
import { hasDid } from "@/lib/authedAgent";

export const dynamic = "force-dynamic";

function Landing() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center bg-background px-6 text-center text-foreground">
      <h1 className="text-6xl font-bold tracking-tight">tvlog</h1>
      <p className="mt-4 text-lg text-gray-400">{TAGLINE}</p>
      <Link
        href="/login"
        className="mt-10 rounded-full bg-white px-8 py-3 text-base font-semibold text-black transition-colors hover:bg-gray-200"
      >
        Sign in
      </Link>
    </div>
  );
}

export default async function Home() {
  const session = await getSession();
  if (!session.did) return <Landing />;

  // Started first, so it runs alongside everything below; bounded, so a slow
  // or failing TMDB never holds the page up (the row is just left out).
  const trending = trendingWithin(getTrendingTv(), DISCOVER_WAIT_MS, (err) =>
    console.warn("[home] trending unavailable; no Discover row", errFields(err)),
  );

  // The Activity row (the viewer's tvlog follows' activity, after round
  // tiles of suggested people): local queries (plus cached show details),
  // bounded the same way; never a per-person network call. Bluesky follows
  // are read only after the viewer taps (the one-line question in the
  // Activity section, until answered; or Settings → Find friends).
  const friends = friendsRowFor(session.did);
  const people = suggestionsFor(session.did);
  const askBluesky = blueskySuggestState(session.did) === null;

  // A cookie the server can no longer back (OAuth store wiped by a restart):
  // clear it and go to sign-in, rather than a landing page under a stale header.
  const agent = await getAuthedAgent().catch(() => null);
  if (!hasDid(agent)) redirect("/api/auth/expired");

  let watching: WatchingResult = { shows: [], inProgressCount: 0, recentCount: 0 };
  try {
    const routing = await resolveRouting(agent, session);
    watching = await readWatching(agent, routing);
  } catch (err) {
    console.error("[home] watching failed; rendering empty", {
      did: agent.did,
      ...errFields(err),
    });
    watching = { shows: [], inProgressCount: 0, recentCount: 0 };
  }

  return (
    <HomeView
      watching={watching}
      trending={await trending}
      friends={await friends}
      people={await people}
      ask={askBluesky ? (session.handle ?? session.did) : null}
    />
  );
}

function HomeView({
  watching,
  trending,
  friends,
  people,
  ask,
}: {
  watching: WatchingResult;
  trending: TrendingShow[];
  friends: FriendsRowItem[];
  people: Suggestion[];
  // Not answered the Bluesky question yet: the viewer's handle (for a re-sign-in).
  ask: string | null;
}) {
  const known = watching.knownTmdbIds ?? [];
  const discover = pickDiscover(trending, known);
  // Under Discover: the one social row (suggested people first, then the
  // activity of people followed), with the one-line Bluesky question under
  // its heading until answered (the section shows for it alone); at the top
  // when there is no Discover row.
  const social =
    friends.length > 0 || people.length > 0 || ask ? (
      <FriendsRow
        key="activity"
        items={friends}
        people={people}
        prompt={ask ? <FollowAllLine viewer={ask} /> : undefined}
        first={discover.length === 0}
      />
    ) : null;
  return (
    <Watching
      shows={watching.shows}
      inProgressCount={watching.inProgressCount}
      recentCount={watching.recentCount}
      // Unknown (the read failed): no Trakt pointer, no watchlist pointer.
      hasLogs={watching.hasLogs ?? true}
      hasWatchlist={watching.hasWatchlist ?? false}
      discover={discover.length > 0 ? <DiscoverRow shows={discover} /> : null}
      friends={social}
    />
  );
}
