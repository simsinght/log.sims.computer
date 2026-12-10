import { NotesFallback } from "@/components/OwnNotesList";
import { Page, PageTitle } from "@/components/ui/Page";

// Going back to /profile/notes after the router dropped its copy: the rows
// as they were left (NotesFallback), else a skeleton; never the profile's.
export default function Loading() {
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <PageTitle>Notes</PageTitle>
        <div className="mt-4">
          <NotesFallback />
        </div>
      </div>
    </Page>
  );
}
