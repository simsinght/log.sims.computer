import { Page } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

export default function Loading() {
  return (
    <Page pulse>
      <NavHold />
      <div className="hero-under-header h-48 w-full bg-surface sm:h-64" />

      <div className="container mx-auto max-w-3xl px-4 pb-16">
        <div className="relative -mt-7">
          <div className="flex gap-4">
            <div className="aspect-[2/3] w-24 shrink-0 rounded-md bg-raised sm:w-32" />
            <div className="min-w-0 flex-1 pt-2">
              <div className="h-7 w-2/3 rounded bg-raised" />
              <div className="mt-3 h-4 w-16 rounded bg-raised" />
            </div>
          </div>

          <div className="mt-4 h-9 w-40 rounded-full bg-raised" />

          <div className="mt-4 space-y-2">
            <div className="h-3 w-full rounded bg-surface" />
            <div className="h-3 w-11/12 rounded bg-surface" />
            <div className="h-3 w-2/3 rounded bg-surface" />
          </div>
        </div>

        <div className="mt-8">
          <div className="mb-3 h-3 w-20 rounded bg-raised" />
          <div className="divide-y divide-gray-800/70">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 py-2.5">
                <div className="aspect-[2/3] w-10 shrink-0 rounded bg-raised" />
                <div className="min-w-0 flex-1">
                  <div className="h-4 w-28 rounded bg-raised" />
                  <div className="mt-2 h-3 w-20 rounded bg-surface" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Page>
  );
}
