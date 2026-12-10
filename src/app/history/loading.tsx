import { HistorySkeleton } from "@/components/HistoryList";
import HistoryTitle from "@/components/HistoryTitle";
import { HistoryControlsPlaceholder } from "@/components/HistoryControls";
import HistoryRestored from "@/components/HistoryRestored";

export default function Loading() {
  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-0 sm:pt-8">
        <HistoryRestored
          fallback={
            <>
              <HistoryTitle />
              <HistoryControlsPlaceholder />
              <HistorySkeleton />
            </>
          }
        />
      </div>
    </div>
  );
}
