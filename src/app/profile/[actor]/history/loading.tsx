import { HistorySkeleton } from "@/components/HistoryList";
import { PersonHistoryTitle } from "@/components/PersonHistoryList";
import { Page } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

export default function Loading() {
  return (
    <Page>
      <NavHold />
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">
        <PersonHistoryTitle />
        <div className="min-h-11" />
        <HistorySkeleton />
      </div>
    </Page>
  );
}
