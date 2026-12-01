import { Suspense } from "react";
import type { Agent } from "@atproto/api";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/atproto/spaces";
import type { HistoryPage } from "@/lib/history";
import { historyPage } from "@/lib/appview/readers";
import HistoryList, { HistorySkeleton } from "@/components/HistoryList";
import HistoryTitle from "@/components/HistoryTitle";
import { HistoryPanels, HistoryViewProvider } from "@/components/HistoryView";

export const dynamic = "force-dynamic";

// The full watch history, a page at a time: the first page (from the appview
// index in true watched order when it's ready for the account, else one diary
// listRecords request) streams in behind <Suspense>; later pages come from
// GET /api/history. A failed read shows a line instead of throwing the page —
// and, through resolveRouting, never falls back from a diary space to the
// public repo. The Shows view is fetched by the browser from
// GET /api/history/shows (the watch index) only when chosen, so this page
// never waits on it.
async function FirstPage({
  agent,
  session,
}: {
  agent: Agent & { did: string };
  session: AppSession;
}) {
  let page: HistoryPage;
  try {
    const routing = await resolveRouting(agent, session);
    page = await historyPage(agent, routing);
  } catch (err) {
    console.error("[history] first page failed; rendering error line", {
      did: agent.did,
      ...errFields(err),
    });
    return (
      <p className="text-sm text-gray-500">Couldn’t load your history.</p>
    );
  }
  return <HistoryList initial={page} />;
}

export default async function HistoryPage() {
  const agent = await requireAgent();
  const session = await getSession();

  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">
        <HistoryViewProvider>
          <HistoryTitle />
          <HistoryPanels
            episodes={
              <Suspense fallback={<HistorySkeleton />}>
                <FirstPage agent={agent} session={session} />
              </Suspense>
            }
          />
        </HistoryViewProvider>
      </div>
    </div>
  );
}
