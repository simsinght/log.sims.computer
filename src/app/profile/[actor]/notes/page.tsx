import Link from "next/link";
import { redirect } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { parseActor, resolveActor, type Actor } from "@/lib/social/actor";
import { PERSON_NOTES_PAGE, personPopfeedNotes } from "@/lib/notesHere";
import { HereRow } from "@/components/NotesTabs";
import { memberDisplayName } from "@/lib/displayNameServer";
import { handleAsName } from "@/lib/displayName";
import { profileHref } from "@/lib/routes";
import { Page, PageTitle } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

// Someone else's notes (their profile's Notes "See all"): the reviews and
// notes with text the index holds from them (src/lib/notesHere.ts
// personPopfeedNotes), show-, season- and episode-level, newest first, 30 a
// page, each row opening the note's page. Signed-in viewers only. Your own
// notes are /profile/notes.

function int(v: string | string[] | undefined): number {
  const s = Array.isArray(v) ? v[0] : v;
  return s && /^\d{1,3}$/.test(s) ? Math.max(1, Number(s)) : 1;
}

export default async function PersonNotesPage({
  params,
  searchParams,
}: {
  params: Promise<{ actor: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const agent = await requireAgent();
  const input = parseActor((await params).actor);
  let actor: Actor | null = null;
  if (input) actor = await resolveActor(input).catch(() => null);
  if (actor?.did === agent.did) redirect("/profile/notes");
  const page = int((await searchParams).page);
  const r = actor ? await personPopfeedNotes(actor.did, { limit: PERSON_NOTES_PAGE, offset: (page - 1) * PERSON_NOTES_PAGE }) : { items: [], total: 0 };
  const name = actor ? (memberDisplayName(actor.did) ?? actor.displayName ?? handleAsName(actor.handle) ?? actor.did) : null;
  const base = actor ? `${profileHref(actor.handle ?? actor.did)}/notes` : "";
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        {actor && (
          <p className="truncate text-sm text-gray-500">
            <Link href={profileHref(actor.handle ?? actor.did)} prefetch={false} className="hover:text-gray-300">
              {name}
            </Link>
          </p>
        )}
        <div className="mb-2">
          <PageTitle>Notes</PageTitle>
        </div>
        {r.items.length === 0 ? (
          <p className="py-4 text-sm text-gray-500">{actor ? "No notes." : "Account not found."}</p>
        ) : (
          <>
            <ul className="divide-y divide-gray-800/70">
              {r.items.map((it) => (
                <HereRow key={it.key} it={it} />
              ))}
            </ul>
            {r.total > page * PERSON_NOTES_PAGE && (
              <Link href={`${base}?page=${page + 1}`} prefetch={false} className="mt-2 flex min-h-11 items-center text-sm text-gray-400 hover:text-white">
                Older notes
              </Link>
            )}
          </>
        )}
      </div>
    </Page>
  );
}
