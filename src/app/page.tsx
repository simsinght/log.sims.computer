import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { TAGLINE } from "@/lib/siteCopy";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import type { WatchingResult } from "@/lib/watching";
import { watching as readWatching } from "@/lib/appview/readers";
import Watching from "@/components/Watching";
import DiscoverRow from "@/components/DiscoverRow";
import FriendsRow from "@/components/FriendsRow";
import { friendsRowFor, type FriendsRowItem } from "@/lib/friends/server";
import { getTrendingTv } from "@/lib/tmdb";
import {
  DISCOVER_WAIT_MS,
  pickDiscover,
  trendingWithin,
  type TrendingShow,
} from "@/lib/discover";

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

  // The Friends row: one local query (plus cached show details), bounded
  // the same way; never a per-friend network call.
  const friends = friendsRowFor(session.did);

  // A cookie the server can no longer back (OAuth store wiped by a restart):
  // clear it and go to sign-in, rather than a landing page under a stale header.
  const agent = await getAuthedAgent().catch(() => null);
  if (!agent || !agent.did) redirect("/api/auth/expired");

  let watching: WatchingResult = { shows: [], inProgressCount: 0, recentCount: 0 };
  try {
    const routing = await resolveRouting(agent, session);
    watching = await readWatching(agent as typeof agent & { did: string }, routing);
  } catch (err) {
    console.error("[home] watching failed; rendering empty", {
      did: agent.did,
      ...errFields(err),
    });
    watching = { shows: [], inProgressCount: 0, recentCount: 0 };
  }

  return <HomeView watching={watching} trending={await trending} friends={await friends} />;
}

function HomeView({
  watching,
  trending,
  friends,
}: {
  watching: WatchingResult;
  trending: TrendingShow[];
  friends: FriendsRowItem[];
}) {
  const known = watching.knownTmdbIds ?? [];
  const discover = pickDiscover(trending, known);
  return (
    <Watching
      shows={watching.shows}
      inProgressCount={watching.inProgressCount}
      recentCount={watching.recentCount}
      // Unknown (the read failed): no Trakt pointer, no watchlist pointer.
      hasLogs={watching.hasLogs ?? true}
      hasWatchlist={watching.hasWatchlist ?? false}
      discover={discover.length > 0 ? <DiscoverRow shows={discover} /> : null}
      friends={friends.length > 0 ? <FriendsRow items={friends} first={discover.length === 0} /> : null}
    />
  );
}
