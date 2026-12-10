import { WATCHING_GRID_CLASS } from "@/components/watchingGrid";
import {
  POSTER_ROW_HEADING_GAP,
  POSTER_ROW_SECTION_GAP,
  PosterRowSkeleton,
} from "@/components/PosterRow";
import { Page } from "@/components/ui/Page";
import { DISCOVER_CAPTIONS } from "@/lib/discover";

export default function Loading() {
  return (
    <Page>
      <div className="container mx-auto max-w-3xl px-4 pb-12 pt-3">
        <div aria-hidden>
          {/* Discover (PosterRow's sizes), then the Next up heading. */}
          <PosterRowSkeleton captionLines={DISCOVER_CAPTIONS === "B" ? 1 : 0} />
          <div
            className={`${POSTER_ROW_SECTION_GAP} ${POSTER_ROW_HEADING_GAP} h-5 w-16 animate-pulse rounded bg-raised`}
          />
          <div className={`animate-pulse ${WATCHING_GRID_CLASS}`}>
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="overflow-hidden rounded-lg border border-gray-800 bg-surface"
              >
                <div className="aspect-video w-full bg-raised" />
                <div className="flex flex-col gap-2 p-3">
                  <div className="h-3.5 w-4/5 rounded bg-raised" />
                  <div className="h-3 w-3/5 rounded bg-raised" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Page>
  );
}
