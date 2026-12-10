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
import {
  friendsRowFor,
  suggestionsFor,
  type HomeRowItem,
  type Suggestion,
} from "@/lib/friends/server";
import { getTrendingTv } from "@/lib/tmdb";
import { DISCOVER_WAIT_MS, trendingWithin, type DiscoverItem } from "@/lib/discover";
import { discoverRowFor } from "@/lib/discoverServer";
import type { RecordRouting } from "@/lib/atproto/routing";
import { hasDid } from "@/lib/authedAgent";
import { isProduction } from "@/lib/config";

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

export default async function Home({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getSession();
  if (!session.did) return <Landing />;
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
  } catch (err) {
    console.error("[home] watching failed; rendering empty", {
      did: agent.did,
      ...errFields(err),
    });
    watching = { shows: [], inProgressCount: 0, recentCount: 0 };
  }

  // The personal mix (lib/discoverServer): cached per viewer, bounded by its
  // own small time budget, the trending row whenever it can't do better.
  const discover = await discoverRowFor({
    did: agent.did,
    handle: session.handle,
    routing,
    known: watching.knownTmdbIds ?? [],
    onGrid: watching.shows.map((s) => s.tmdbId),
    trending,
  });

  // Dev only: ?discoverCaptions=A|B to screenshot both caption variants.
  const asked = isProduction() ? undefined : (await searchParams)?.discoverCaptions;
  const captions = asked === "A" || asked === "B" ? asked : undefined;

  return (
    <HomeView
      watching={watching}
      discover={discover}
      captions={captions}
      friends={await friends}
      people={await people}
    />
  );
}

function HomeView({
  watching,
  discover,
  captions,
  friends,
  people,
}: {
  watching: WatchingResult;
  discover: DiscoverItem[];
  captions?: "A" | "B";
  friends: HomeRowItem[];
  people: Suggestion[];
}) {
  // Under Discover: the one social row (suggested people first, then the
  // activity of people followed); at the top when there is no Discover row.
  const social =
    friends.length > 0 || people.length > 0 ? (
      <FriendsRow key="activity" items={friends} people={people} first={discover.length === 0} />
    ) : null;
  return (
    <Watching
      shows={watching.shows}
      inProgressCount={watching.inProgressCount}
      recentCount={watching.recentCount}
      // Unknown (the read failed): no Trakt pointer, no watchlist pointer.
      hasLogs={watching.hasLogs ?? true}
      hasWatchlist={watching.hasWatchlist ?? false}
      discover={discover.length > 0 ? <DiscoverRow key="discover" shows={discover} captions={captions} /> : null}
      friends={social}
    />
  );
}
