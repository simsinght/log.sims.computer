import { notFound } from "next/navigation";
import { requireAgent } from "@/lib/requireAuth";
import { notePageFor } from "@/lib/notePage";
import NoteView from "@/components/NotePage";
import { Page } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

function param(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

/**
 * One note and its replies (/note/<author DID>/<log rkey>): where a note
 * row's reply control and a reply notification lead. Signed in only (the
 * gate; no link preview). A note this viewer can't read, a friends-only one
 * they aren't a mutual friend for, or none at all: the app's not-found,
 * the same for each (src/lib/notePage.ts).
 */
export default async function NotePage({ params }: { params: Promise<{ author: string; rkey: string }> }) {
  const { author, rkey } = await params;
  const agent = await requireAgent();
  const note = await notePageFor(agent, agent.did, param(author), param(rkey));
  if (!note) notFound();
  return (
    <Page>
      <div className="container mx-auto max-w-2xl px-4 pt-6 sm:pt-8">
        <NoteView key={`${note.author.did}/${note.rkey}`} note={note} viewer={agent.did} />
      </div>
    </Page>
  );
}
