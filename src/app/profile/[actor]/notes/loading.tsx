import { NotesFallback } from "@/components/OwnNotesList";
import { Page, PageTitle } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

// Going back to someone's notes after the router dropped its copy: the rows
// as they were left (NotesFallback), else a skeleton; never their profile's.
export default function Loading() {
  return (
    <Page>
      <NavHold />
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <PageTitle>Notes</PageTitle>
        <div className="min-h-11" />
        <div className="mt-1">
          <NotesFallback others />
        </div>
      </div>
    </Page>
  );
}
