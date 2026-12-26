import { requireAgent } from "@/lib/requireAuth";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import type { WatchlistShow } from "@/lib/atproto/records";
import { watchlist } from "@/lib/appview/readers";
import WatchlistGrid from "@/components/WatchlistGrid";
import { Page, PageTitle } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

export default async function WatchlistPage() {
  const agent = await requireAgent();
  const session = await getSession();

  let shows: WatchlistShow[] = [];
  let canBump = false;
  try {
    const routing = await resolveRouting(agent, session);
    canBump = routing.watchlist.mode === "public";
    shows = await watchlist(agent, routing);
  } catch {
    shows = [];
  }

  return (
    <Page>
      <div className="container mx-auto max-w-6xl px-4 pb-12 pt-8">
        <div className="mb-8">
          <PageTitle>Watchlist</PageTitle>
          <p className="mt-1 text-gray-400">Shows to watch next.</p>
        </div>

        <WatchlistGrid shows={shows} canBump={canBump} />
      </div>
    </Page>
  );
}
