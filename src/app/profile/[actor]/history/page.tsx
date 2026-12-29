import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { personHistoryIndexed, personHistoryEpisodesEmpty, personHistoryPage } from "@/lib/social/person";
import { memberDisplayName } from "@/lib/displayNameServer";
import { handleAsName } from "@/lib/displayName";
import { personHistoryHref, profileHref } from "@/lib/routes";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import HistoryList, { HistorySkeleton } from "@/components/HistoryList";
import { EpisodesFallback } from "@/components/HistoryRestored";
import HistoryTitle from "@/components/HistoryTitle";
import { HistoryPanels, HistoryViewProvider } from "@/components/HistoryView";
import HistoryControls from "@/components/HistoryControls";
import PersonHistoryList, { PersonHistoryTitle } from "@/components/PersonHistoryList";
import { filterQuery, paramsFromRecord, parseHistoryFilter, type HistoryFilter } from "@/lib/historyFilter";
import { Page } from "@/components/ui/Page";
import { HeldFallback } from "@/components/NavHold";

export const dynamic = "force-dynamic";

// Someone else's history (their profile's Recently watched "See all"),
// read-only and public only (src/lib/social/person.ts personHistoryPage,
// src/lib/appview/readers.ts public*):
//  - an account the index answers for (their diary in their public repo, the
//    index ready): /history itself, parameterised by whose history —
//    Episodes / Seasons / Shows, search, the filter sheet (their public
//    tags, binge stages), ?q=&tag=&binge= in the URL — from
//    /api/profile/<actor>/history[/shows|/seasons|/tags];
//  - anyone else: the plain Episodes list, read live from their public repo
//    a page at a time (no switch, search or filters: those need the whole
//    history at once).
// Signed-in viewers only, as the profile (signed out: the sign-in page).
// Your own is /history.

function Quiet({ children }: { children: React.ReactNode }) {
  return <p className="pt-3 text-sm text-gray-500 sm:pt-0">{children}</p>;
}

function failedLine(reason: "slow-down" | "unavailable") {
  return <Quiet>{reason === "slow-down" ? SLOW_DOWN_MESSAGE : "Couldn't load this history. Try again in a moment."}</Quiet>;
}

async function FullFirstPage({ actor, filter }: { actor: Actor; filter: HistoryFilter }) {
  const r = await personHistoryPage(actor.did, undefined, filter);
  if (!r.ok) return failedLine(r.reason);
  return <HistoryList initial={r.page} initialQuery={filterQuery(filter)} />;
}

async function PlainFirstPage({ actor }: { actor: Actor }) {
  const r = await personHistoryPage(actor.did);
  if (!r.ok) return failedLine(r.reason);
  return <PersonHistoryList initial={r.page} endpoint={`/api${personHistoryHref(actor.did)}`} author={actor.did} />;
}

export default async function PersonHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ actor: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const agent = await requireAgent();
  const input = parseActor((await params).actor);
  let actor: Actor | null = null;
  let failed = false;
  if (input) {
    try {
      actor = await resolveActor(input);
    } catch {
      failed = true;
    }
  }
  const sp = await searchParams;
  if (actor?.did === agent.did) {
    const qs = filterQuery(parseHistoryFilter(paramsFromRecord(sp)));
    redirect(`/history${qs ? `?${qs}` : ""}`);
  }
  const shell = (children: React.ReactNode) => (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">{children}</div>
    </Page>
  );
  if (!actor) {
    return shell(
      <>
        <PersonHistoryTitle />
        <Quiet>{failed ? "Couldn't look this account up. Try again in a moment." : "Account not found."}</Quiet>
      </>,
    );
  }
  const name = memberDisplayName(actor.did) ?? actor.displayName ?? handleAsName(actor.handle) ?? actor.did;
  // Whose: their name under the title, back to their profile (the switch's
  // labels hang down at the right on phones, so it stays left).
  const whose = (
    <div className="flex min-h-11 items-center pr-28 sm:pr-0">
      <p className="min-w-0 truncate text-sm text-gray-400" data-history-whose>
        <Link href={profileHref(actor.handle ?? actor.did)} prefetch={false} className="hover:text-gray-200">
          {name}
        </Link>
      </p>
    </div>
  );

  if (!personHistoryIndexed(actor.did)) {
    return shell(
      <>
        <PersonHistoryTitle />
        {whose}
        <Suspense fallback={<HeldFallback><HistorySkeleton /></HeldFallback>}>
          <PlainFirstPage actor={actor} />
        </Suspense>
      </>,
    );
  }

  const filter = parseHistoryFilter(paramsFromRecord(sp));
  return shell(
    <HistoryViewProvider
      initialFilter={filter}
      account={agent.did}
      api={`/api${personHistoryHref(actor.did)}`}
      noteAuthor={actor.did}
      {...(personHistoryEpisodesEmpty(actor.did) ? { startView: "shows" as const } : {})}
    >
      <HistoryTitle />
      {whose}
      <HistoryControls />
      <HistoryPanels
        episodes={
          <Suspense fallback={<HeldFallback><EpisodesFallback /></HeldFallback>}>
            <FullFirstPage actor={actor} filter={filter} />
          </Suspense>
        }
      />
    </HistoryViewProvider>,
  );
}
