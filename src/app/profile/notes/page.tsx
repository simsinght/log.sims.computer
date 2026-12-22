import { Suspense } from "react";
import type { Agent } from "@atproto/api";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { errFields } from "@/lib/errors";
import { ownNotesPage, type OwnNotesPage } from "@/lib/ownNotes";
import OwnNotesList, { NotesFallback } from "@/components/OwnNotesList";
import { Page, PageTitle } from "@/components/ui/Page";
import { HeldFallback } from "@/components/NavHold";

export const dynamic = "force-dynamic";

// The first page streams in behind <Suspense> (the title paints at once);
// later pages come from GET /api/profile/notes. A failed read shows a line.
async function FirstPage({ agent, session }: { agent: Agent & { did: string }; session: AppSession }) {
  let page: OwnNotesPage;
  try {
    page = await ownNotesPage(agent, await resolveRouting(agent, session));
  } catch (err) {
    console.error("[profile/notes] first page failed", errFields(err));
    return <p className="text-sm text-gray-500">Couldn’t load your notes. Try again in a moment.</p>;
  }
  return <OwnNotesList initial={page} account={agent.did} />;
}

// Every note the signed-in account wrote (the profile's Notes "See all"):
// public ones, friends-only and private, newest first (src/lib/ownNotes.ts).
export default async function OwnNotesPage() {
  const agent = await requireAgent();
  const session = await getSession();
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <PageTitle>Notes</PageTitle>
        <div className="mt-4">
          <Suspense fallback={<HeldFallback><NotesFallback /></HeldFallback>}>
            <FirstPage agent={agent} session={session} />
          </Suspense>
        </div>
      </div>
    </Page>
  );
}
