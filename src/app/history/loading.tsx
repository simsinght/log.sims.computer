import { HistorySkeleton } from "@/components/HistoryList";

export default function Loading() {
  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-8">
        <h1 className="mb-6 text-3xl font-bold tracking-tight">History</h1>
        <HistorySkeleton />
      </div>
    </div>
  );
}
