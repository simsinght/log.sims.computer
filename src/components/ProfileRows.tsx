import Image from "next/image";
import Link from "next/link";
import EpisodeArt from "@/components/EpisodeArt";
import WatchedAgo from "@/components/WatchedAgo";
import type { RecentWatch } from "@/lib/recentWatches";
import type { WatchlistShow } from "@/lib/atproto/records";
import { episodeHref, showHref } from "@/lib/routes";

export const sectionHeading =
  "text-sm font-semibold uppercase tracking-wide text-gray-500";

// The horizontal scroller PeopleRow uses: bleeds out of the page's 16px side
// padding and puts it back as padding + scroll padding, so the first card
// lines up with the heading and the last can scroll clear of the edge.
export const rowClass =
  "no-scrollbar -mx-4 flex snap-x snap-proximity scroll-pl-4 gap-3 overflow-x-auto overscroll-x-contain pl-4";

// With the 12px gap, restores the 16px right inset at the end of a row (end
// padding on a scroller is unreliable in Safari).
export function RowEnd() {
  return <li aria-hidden className="w-1 shrink-0" />;
}

export const RECENT_CARD_WIDTH = "w-40";
export const WATCHLIST_CARD_WIDTH = "w-24";

export function RecentRow({ watches }: { watches: RecentWatch[] }) {
  if (watches.length === 0) {
    return <p className="text-sm text-gray-500">Nothing watched yet.</p>;
  }
  return (
    <ul className={rowClass}>
      {watches.map((w) => {
        const label = `S${w.season}E${w.episode}`;
        return (
          <li key={w.uri} className={`${RECENT_CARD_WIDTH} shrink-0 snap-start`}>
            <Link
              href={episodeHref(w.tmdbId, w.season, w.episode)}
              prefetch={false}
              aria-label={`${w.title} ${label}`}
              className="block"
            >
              <EpisodeArt
                stillUrl={w.stillUrl}
                backdropUrl={w.backdropUrl}
                posterUrl={w.posterUrl}
                sizes="160px"
                className="rounded-md"
              />
              <p className="mt-2 truncate text-sm font-medium" title={w.title}>
                {w.title}
              </p>
              <p className="flex h-4 gap-1.5 text-xs leading-4 text-gray-400">
                <span className="shrink-0">{label}</span>
                <span className="truncate text-gray-600">
                  <WatchedAgo iso={w.watchedAt} />
                </span>
              </p>
            </Link>
          </li>
        );
      })}
      <RowEnd />
    </ul>
  );
}

export function WatchlistRow({ shows }: { shows: WatchlistShow[] }) {
  if (shows.length === 0) {
    return (
      <p className="text-sm text-gray-500">Nothing on your watchlist yet.</p>
    );
  }
  return (
    <ul className={rowClass}>
      {shows.map((show) => (
        <li
          key={show.tmdbId}
          className={`${WATCHLIST_CARD_WIDTH} shrink-0 snap-start`}
        >
          <Link href={showHref(show.tmdbId)} prefetch={false} className="block">
            <div className="relative aspect-[2/3] w-full overflow-hidden rounded-md bg-[#1c1c1c]">
              {show.posterUrl ? (
                <Image
                  src={show.posterUrl}
                  alt=""
                  fill
                  sizes="96px"
                  loading="lazy"
                  className="object-cover"
                />
              ) : (
                <span className="flex h-full items-center justify-center p-2 text-center text-xs text-gray-500">
                  No poster
                </span>
              )}
            </div>
            <p className="mt-2 line-clamp-2 h-10 text-sm leading-5">
              {show.title}
            </p>
          </Link>
        </li>
      ))}
      <RowEnd />
    </ul>
  );
}

/** Placeholder row while a section streams in (also used by loading.tsx). */
export function RowSkeleton({ kind }: { kind: "recent" | "watchlist" }) {
  const count = kind === "recent" ? 3 : 4;
  return (
    <ul aria-hidden className={`${rowClass} animate-pulse overflow-hidden`}>
      {Array.from({ length: count }).map((_, i) => (
        <li
          key={i}
          className={`${kind === "recent" ? RECENT_CARD_WIDTH : WATCHLIST_CARD_WIDTH} shrink-0`}
        >
          <div
            className={`${kind === "recent" ? "aspect-video" : "aspect-[2/3]"} w-full rounded-md bg-[#1c1c1c]`}
          />
          <div className="mt-2 h-3.5 w-4/5 rounded bg-[#1c1c1c]" />
          <div className="mt-1.5 h-3 w-1/2 rounded bg-[#1c1c1c]" />
        </li>
      ))}
    </ul>
  );
}
