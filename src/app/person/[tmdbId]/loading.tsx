import { RowSkeleton } from "@/components/ProfileRows";

export default function Loading() {
  return (
    <div className="flex-1 animate-pulse bg-[#0a0a0a] text-[#ededed]">
      <div
        className="container mx-auto max-w-3xl px-4 pb-12 pt-6"
        aria-hidden="true"
      >
        <div className="flex gap-4">
          <div className="aspect-[2/3] w-24 shrink-0 rounded-md bg-[#1c1c1c]" />
          <div className="min-w-0 flex-1 self-end pb-1">
            <div className="h-7 w-2/3 rounded bg-[#1c1c1c]" />
            <div className="mt-2 h-4 w-16 rounded bg-[#1c1c1c]" />
            <div className="mt-1.5 h-4 w-28 rounded bg-[#141414]" />
          </div>
        </div>

        <div className="mt-4 space-y-2">
          <div className="h-3 w-full rounded bg-[#141414]" />
          <div className="h-3 w-11/12 rounded bg-[#141414]" />
          <div className="h-3 w-full rounded bg-[#141414]" />
          <div className="h-3 w-2/3 rounded bg-[#141414]" />
        </div>

        {[0, 1].map((i) => (
          <div key={i} className="mt-8">
            <div className="mb-3 h-3.5 w-16 rounded bg-[#1c1c1c]" />
            <RowSkeleton kind="watchlist" />
          </div>
        ))}
      </div>
    </div>
  );
}
