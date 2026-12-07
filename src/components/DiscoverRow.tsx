import Link from "next/link";
import { Poster, RowEnd, rowClass, sectionHeading } from "@/components/ProfileRows";
import type { TrendingShow } from "@/lib/discover";
import { showHref } from "@/lib/routes";

// A little wider than the profile rows' 96px: about 3.3 posters show at a
// 402pt phone width, so the cut-off one says "scroll".
const CARD_WIDTH = "w-[108px]";
// The first few are on screen at load: fetched eagerly.
const EAGER = 4;

/**
 * The home's Discover row: this week's trending shows the viewer has not
 * shelved or logged (lib/discover), as the profile's Watchlist row draws them
 * (poster, title under it), each opening the show page. Nothing to show: no
 * section at all.
 */
export default function DiscoverRow({ shows }: { shows: TrendingShow[] }) {
  if (shows.length === 0) return null;
  return (
    <section aria-labelledby="discover-heading" data-discover>
      <h2 id="discover-heading" className={`mb-3 ${sectionHeading}`}>
        Discover
      </h2>
      <ul
        // Focusable so the row can be scrolled with the arrow keys.
        tabIndex={0}
        aria-labelledby="discover-heading"
        className={`${rowClass} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40`}
      >
        {shows.map((show, i) => (
          <li key={show.tmdbId} className={`${CARD_WIDTH} shrink-0 snap-start`}>
            <Link href={showHref(show.tmdbId)} prefetch={false} className="block">
              <Poster url={show.posterUrl} sizes="108px" priority={i < EAGER} />
              <p className="mt-2 line-clamp-2 h-10 text-sm leading-5">
                {show.title}
              </p>
            </Link>
          </li>
        ))}
        <RowEnd />
      </ul>
    </section>
  );
}
