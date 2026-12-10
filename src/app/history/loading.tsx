import { HistorySkeleton } from "@/components/HistoryList";
import HistoryTitle from "@/components/HistoryTitle";
import { HistoryControlsPlaceholder } from "@/components/HistoryControls";
import { Page } from "@/components/ui/Page";

export default function Loading() {
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">
        <HistoryTitle />
        <HistoryControlsPlaceholder />
        <HistorySkeleton />
      </div>
    </Page>
  );
}
