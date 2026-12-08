import { WATCHING_GRID_CLASS } from "@/components/watchingGrid";
import {
  POSTER_ROW_HEADING_GAP,
  POSTER_ROW_SECTION_GAP,
  PosterRowSkeleton,
} from "@/components/PosterRow";

export default function Loading() {
  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-3">
        <div aria-hidden>
          {/* Discover (PosterRow's sizes), then the Next up heading. */}
          <PosterRowSkeleton />
          <div
            className={`${POSTER_ROW_SECTION_GAP} ${POSTER_ROW_HEADING_GAP} h-5 w-16 animate-pulse rounded bg-[#1c1c1c]`}
          />
          <div className={`animate-pulse ${WATCHING_GRID_CLASS}`}>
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
