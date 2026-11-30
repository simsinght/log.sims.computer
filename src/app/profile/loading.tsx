import { RowSkeleton, sectionHeading } from "@/components/ProfileRows";

export default function Loading() {
  return (
    <div className="min-h-screen bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-6">
        <div className="flex animate-pulse items-center gap-4" aria-hidden="true">
          <div className="h-16 w-16 shrink-0 rounded-full bg-[#1c1c1c]" />
          <div className="flex-1">
            <div className="h-6 w-40 rounded bg-[#1c1c1c]" />
            <div className="mt-2 h-3.5 w-28 rounded bg-[#1c1c1c]" />
          </div>
        </div>
        <section className="mt-8">
          <h2 className={`mb-3 ${sectionHeading}`}>Recently watched</h2>
          <RowSkeleton kind="recent" />
        </section>
        <section className="mt-8">
          <h2 className={`mb-3 ${sectionHeading}`}>Watchlist</h2>
          <RowSkeleton kind="watchlist" />
        </section>
      </div>
    </div>
  );
}
