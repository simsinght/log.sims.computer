import Link from "next/link";
import { redirect } from "next/navigation";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import type { WatchingResult } from "@/lib/watching";
import { watching as readWatching } from "@/lib/appview/readers";
import Watching from "@/components/Watching";

export const dynamic = "force-dynamic";

function Landing() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center bg-[#0a0a0a] px-6 text-center text-[#ededed]">
      <h1 className="text-6xl font-bold tracking-tight">tvlog</h1>
      <p className="mt-4 text-lg text-gray-400">a personal TV log</p>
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

  return (
    <Watching
      shows={watching.shows}
      inProgressCount={watching.inProgressCount}
      recentCount={watching.recentCount}
    />
  );
}
