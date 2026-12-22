import { Suspense } from "react";
import type { Agent } from "@atproto/api";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/errors";
import type { HistoryPage } from "@/lib/history";
import { historyPage } from "@/lib/appview/readers";
import { withEpisodeFavorites } from "@/lib/historyRatings";
import { withNoteFlags } from "@/lib/historyNotes";
import HistoryList from "@/components/HistoryList";
import { EpisodesFallback } from "@/components/HistoryRestored";
import HistoryTitle from "@/components/HistoryTitle";
import { HistoryPanels, HistoryViewProvider } from "@/components/HistoryView";
import HistoryControls from "@/components/HistoryControls";
import {
  filterQuery,
  isFilterActive,
  paramsFromRecord,
  parseHistoryFilter,
  type HistoryFilter,
} from "@/lib/historyFilter";
import { Page } from "@/components/ui/Page";
import { HeldFallback } from "@/components/NavHold";

export const dynamic = "force-dynamic";

// The full watch history, a page at a time: the first page (from the appview
// index in true watched order when it's ready for the account, else one diary
// listRecords request) streams in behind <Suspense>; later pages come from
// GET /api/history. A failed read shows a line instead of throwing the page —
// and, through resolveRouting, never falls back from a diary space to the
// public repo. The Shows view is fetched by the browser from
// GET /api/history/shows (the watch index) only when chosen, so this page
// never waits on it. A search/filter in the URL (?q=&tag=&binge=, see
// src/lib/historyFilter.ts) is read here, so back and refresh land on the
// same matching rows.
async function FirstPage({
  agent,
  session,
  filter,
}: {
  agent: Agent & { did: string };
  session: AppSession;
  filter: HistoryFilter;
}) {
  let page: HistoryPage;
  try {
    const routing = await resolveRouting(agent, session);
    page = withEpisodeFavorites(
      agent.did,
      await withNoteFlags(
        agent,
        routing,
        await historyPage(agent, routing, undefined, isFilterActive(filter) ? filter : undefined),
      ),
    );
  } catch (err) {
    console.error("[history] first page failed; rendering error line", {
      did: agent.did,
      ...errFields(err),
    });
    return (
      <p className="text-sm text-gray-500">Couldn’t load your history.</p>
    );
  }
  return <HistoryList initial={page} initialQuery={filterQuery(filter)} />;
}

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const agent = await requireAgent();
  const session = await getSession();
  const filter = parseHistoryFilter(paramsFromRecord(await searchParams));

  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">
        <HistoryViewProvider initialFilter={filter} account={agent.did}>
          <HistoryTitle />
          <HistoryControls />
          <HistoryPanels
            episodes={
              <Suspense fallback={<HeldFallback><EpisodesFallback /></HeldFallback>}>
                <FirstPage agent={agent} session={session} filter={filter} />
              </Suspense>
            }
          />
        </HistoryViewProvider>
      </div>
    </Page>
  );
}
