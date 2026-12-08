import { WATCHING_GRID_CLASS } from "@/components/watchingGrid";
import { rowClass } from "@/components/ProfileRows";

export default function Loading() {
  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-6">
        <div aria-hidden className="animate-pulse">
          {/* Discover: heading, then the poster row (DiscoverRow's sizes). */}
          <div className="mb-3 h-5 w-20 rounded bg-[#1c1c1c]" />
          <ul className={`${rowClass} overflow-hidden`}>
            {Array.from({ length: 4 }).map((_, i) => (
              <li key={i} className="w-[108px] shrink-0">
                <div className="aspect-[2/3] w-full rounded-md bg-[#1c1c1c]" />
                <div className="mt-2 h-10">
                  <div className="h-3.5 w-4/5 rounded bg-[#1c1c1c]" />
                </div>
              </li>
            ))}
          </ul>
          {/* Next up */}
          <div className="mb-3 mt-8 h-5 w-16 rounded bg-[#1c1c1c]" />
          <div className={WATCHING_GRID_CLASS}>
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="overflow-hidden rounded-lg border border-gray-800 bg-[#141414]"
              >
                <div className="aspect-video w-full bg-[#1c1c1c]" />
                <div className="flex flex-col gap-2 p-3">
                  <div className="h-3.5 w-4/5 rounded bg-[#1c1c1c]" />
                  <div className="h-3 w-3/5 rounded bg-[#1c1c1c]" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
