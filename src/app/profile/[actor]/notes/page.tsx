import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { getSession, type AppSession } from "@/lib/session";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { memberDisplayName } from "@/lib/displayNameServer";
import { handleAsName } from "@/lib/displayName";
import { profileHref } from "@/lib/routes";
import { errFields } from "@/lib/errors";
import { authorNotesPage } from "@/lib/authorNotes";
import type { OwnNotesPage } from "@/lib/ownNotes";
import OwnNotesList, { NotesFallback, othersNotesSnapshots } from "@/components/OwnNotesList";
import { Page, PageTitle } from "@/components/ui/Page";
import { HeldFallback } from "@/components/NavHold";
import type { Agent } from "@atproto/api";

export const dynamic = "force-dynamic";

// Someone else's notes (their profile's Notes row): the ones this viewer
// may see (src/lib/authorNotes.ts: public, and friends-only for a current
// mutual whose sign-in reads friends spaces; never private), newest first,
// in /profile/notes's list (no filter row, no tags); each row opens the
// note's page, where its heart and replies are. Signed-in viewers only, as
// their history (signed out: the sign-in page). Yours is /profile/notes.

async function FirstPage({ agent, session, actor }: { agent: Agent & { did: string }; session: AppSession; actor: Actor }) {
  let page: OwnNotesPage;
  try {
    page = await authorNotesPage({ agent, session }, actor.did);
  } catch (err) {
    console.error("[profile/actor/notes] first page failed", errFields(err));
    return <p className="text-sm text-gray-500">Couldn’t load these notes. Try again in a moment.</p>;
  }
  return (
    <OwnNotesList
      initial={page}
      account={agent.did}
      endpoint={`/api${profileHref(actor.did)}/notes`}
      store={othersNotesSnapshots}
      filters={false}
    />
  );
}

export default async function PersonNotesPage({ params }: { params: Promise<{ actor: string }> }) {
  const agent = await requireAgent();
  const raw = (await params).actor;
  const input = parseActor(raw);
  let actor: Actor | null = null;
  let failed = false;
  if (input) {
    try {
      actor = await resolveActor(input);
    } catch {
      failed = true;
    }
  }
  const shell = (children: React.ReactNode) => (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <PageTitle>Notes</PageTitle>
        {children}
      </div>
    </Page>
  );
  if (!actor) {
    return shell(
      <p className="mt-4 text-sm text-gray-500">
        {failed ? "Couldn't look this account up. Try again in a moment." : "Account not found."}
      </p>,
    );
  }
  if (actor.did === agent.did) redirect("/profile/notes");
  // One URL per person: the handle when there is a verified one.
  const canonical = actor.handle ?? actor.did;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // parseActor accepted it
  }
  if (decoded !== canonical) redirect(`${profileHref(canonical)}/notes`);
  const name = memberDisplayName(actor.did) ?? actor.displayName ?? handleAsName(actor.handle) ?? actor.did;
  const session = await getSession();
  return shell(
    <>
      {/* Whose: their name under the title, back to their profile (as their history). */}
      <div className="flex min-h-11 items-center">
        <p className="min-w-0 truncate text-sm text-gray-400" data-notes-whose>
          <Link href={profileHref(canonical)} prefetch={false} className="hover:text-gray-200">
            {name}
          </Link>
        </p>
      </div>
      <div className="mt-1">
        <Suspense fallback={<HeldFallback><NotesFallback others /></HeldFallback>}>
          <FirstPage agent={agent} session={session} actor={actor} />
        </Suspense>
      </div>
    </>,
  );
}
