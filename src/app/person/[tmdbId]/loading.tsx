import { RowSkeleton } from "@/components/ProfileRows";
import { Page } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

export default function Loading() {
  return (
    <Page pulse>
      <NavHold />
      <div
        className="container mx-auto max-w-3xl px-4 pb-12 pt-6"
        aria-hidden="true"
      >
        <div className="flex gap-4">
          <div className="aspect-[2/3] w-24 shrink-0 rounded-md bg-raised" />
          <div className="min-w-0 flex-1 self-end pb-1">
            <div className="h-7 w-2/3 rounded bg-raised" />
            <div className="mt-2 h-4 w-16 rounded bg-raised" />
            <div className="mt-1.5 h-4 w-28 rounded bg-surface" />
          </div>
        </div>

        <div className="mt-4 space-y-2">
          <div className="h-3 w-full rounded bg-surface" />
          <div className="h-3 w-11/12 rounded bg-surface" />
          <div className="h-3 w-full rounded bg-surface" />
          <div className="h-3 w-2/3 rounded bg-surface" />
        </div>

        {[0, 1].map((i) => (
          <div key={i} className="mt-8">
            <div className="mb-3 h-3.5 w-16 rounded bg-raised" />
            <RowSkeleton kind="watchlist" />
          </div>
        ))}
      </div>
    </Page>
  );
}
