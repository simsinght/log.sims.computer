import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Agent } from "@atproto/api";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { currentTier, takeGuestProfileRead } from "@/lib/tiers/server";
import { getShowDetail } from "@/lib/tmdb";
import { PAGE_ROWS, friendsOnlyHere, mergeNotes, ownAsAuthor, ownNotesHere, publicNotesHere, type HereNote, type Where } from "@/lib/notesHere";
import { episodeHref, notesHref, seasonHref, showHref } from "@/lib/routes";
import { EMPTY_LINE, HereRow, TabsControl, type NotesTab } from "@/components/NotesTabs";
import { FriendNotesGrant } from "@/components/DiaryNotes";
import { Page, PageTitle } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// Season, episode and page numbers: up to 4 digits; a TMDB id: up to 9
// (most shows since the 2010s have 5 or 6, which this page used to refuse).
function int(v: string | string[] | undefined, digits = 4): number | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  if (s === undefined || !new RegExp(`^\\d{1,${digits}}$`).test(s)) return undefined;
  return Number(s);
}

async function Rows({
  agent,
  session,
  where,
  who,
  page,
}: {
  agent: Agent & { did: string };
  session: AppSession;
  where: Where;
  who: NotesTab;
  page: number;
}) {
  let items: HereNote[] = [];
  let needsGrant = false;
  try {
    if (who === "following") {
      const route = await friendsRouteFor(agent, session);
      const tier = await currentTier();
      const [pub, r] = await Promise.all([
        publicNotesHere(agent.did, where, "following", true),
        friendsOnlyHere({
          agent,
          viewer: agent.did,
          access: route?.access,
          where,
          guest: tier?.tier === "guest" ? takeGuestProfileRead : undefined,
          full: true,
        }),
      ]);
      items = mergeNotes(pub, r.items);
      needsGrant = r.needsGrant;
    } else if (who === "all") {
      const [others, mine] = await Promise.all([publicNotesHere(agent.did, where, "all", true), ownNotesHere(agent.did, where)]);
      items = mergeNotes(others, await ownAsAuthor(agent.did, mine));
    } else {
      items = await ownNotesHere(agent.did, where);
    }
  } catch {
    return <p className="text-sm text-gray-500">Couldn’t load these notes. Try again in a moment.</p>;
  }
  const slice = items.slice((page - 1) * PAGE_ROWS, page * PAGE_ROWS);
  const more = items.length > page * PAGE_ROWS;
  if (slice.length === 0) {
    return (
      <>
        <p className="py-4 text-sm text-gray-500" data-notes-empty>{EMPTY_LINE[who]}</p>
        {needsGrant && <FriendNotesGrant />}
      </>
    );
  }
  const next = `${notesHref(where.tmdbId, { season: where.season, episode: where.episode, who })}&page=${page + 1}`;
  return (
    <>
      <ul className="divide-y divide-gray-800/70" data-notes-page={who}>
        {slice.map((it) => (
          <HereRow key={it.key} it={it} />
        ))}
      </ul>
      {more && (
        <Link href={next} prefetch={false} className="mt-2 flex min-h-11 items-center text-sm text-gray-400 hover:text-white">
          Older notes
        </Link>
      )}
      {needsGrant && <FriendNotesGrant />}
    </>
  );
}

/**
 * Every note on a show, one season or one episode (the Notes section's "All
 * notes"), All | Following | You, newest first, 30 a page (src/lib/notesHere.ts).
 */
export default async function ShowNotesPage({
  params,
  searchParams,
}: {
  params: Promise<{ tmdbId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const agent = await requireAgent();
  const session = await getSession();
  const tmdbId = int((await params).tmdbId, 9);
  if (tmdbId === undefined) notFound();
  const sp = await searchParams;
  const season = int(sp.season);
  const episode = season === undefined ? undefined : int(sp.episode);
  const who: NotesTab = sp.who === "you" ? "you" : sp.who === "all" ? "all" : "following";
  const page = Math.max(1, Math.min(int(sp.page) ?? 1, 100));
  const show = await getShowDetail(tmdbId).catch(() => null);
  if (!show) notFound();
  const where: Where = { tmdbId, season, episode };
  const what =
    season === undefined ? null : episode === undefined ? `Season ${season}` : `S${season}E${episode}`;
  const back = season === undefined ? showHref(tmdbId) : episode === undefined ? seasonHref(tmdbId, season) : episodeHref(tmdbId, season, episode);
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <p className="truncate text-sm text-gray-500">
          <Link href={back} prefetch={false} className="hover:text-gray-300">
            {show.title}
            {what && ` · ${what}`}
          </Link>
        </p>
        <div className="mb-2 flex items-center justify-between gap-3">
          <PageTitle>Notes</PageTitle>
          <TabsControl
            tab={who}
            hrefs={{
              all: notesHref(tmdbId, { season, episode, who: "all" }),
              following: notesHref(tmdbId, { season, episode, who: "following" }),
              you: notesHref(tmdbId, { season, episode, who: "you" }),
            }}
          />
        </div>
        <Suspense key={`${who}:${page}`} fallback={<p className="py-3 text-sm text-gray-500">Loading…</p>}>
          <Rows agent={agent} session={session} where={where} who={who} page={page} />
        </Suspense>
      </div>
    </Page>
  );
}
