import { Page } from "@/components/ui/Page";
import NavHold from "@/components/NavHold";

export default function Loading() {
  return (
    <Page pulse>
      <NavHold />
      <div className="container mx-auto max-w-3xl pb-16 sm:px-4 sm:pt-6">
        <div className="hero-under-header aspect-video w-full bg-surface sm:rounded-lg" />
        <div className="px-4 sm:px-0">
          <div className="mt-4 flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <div className="h-4 w-40 rounded bg-raised" />
              <div className="mt-2 h-6 w-3/4 rounded bg-raised" />
              <div className="mt-2 h-4 w-32 rounded bg-surface" />
            </div>
            {/* The log pill (its width is LOG_PILL_WIDTH). */}
            <div className="h-8 w-14 shrink-0 rounded-full bg-raised" />
          </div>

          <div className="mt-4 space-y-2">
            <div className="h-3 w-full rounded bg-surface" />
            <div className="h-3 w-11/12 rounded bg-surface" />
            <div className="h-3 w-2/3 rounded bg-surface" />
          </div>

          <div className="mt-8 h-[54px] rounded-lg bg-surface" />
          <div className="-mx-4 mt-3 flex gap-3 overflow-hidden pl-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="w-24 shrink-0">
                <div className="aspect-[2/3] w-full rounded-md bg-raised" />
                <div className="mt-2 h-3.5 w-3/4 rounded bg-raised" />
                <div className="mt-1.5 h-3 w-1/2 rounded bg-surface" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </Page>
  );
}
