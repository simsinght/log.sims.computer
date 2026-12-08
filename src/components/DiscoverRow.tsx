import { PosterRowSection } from "@/components/PosterRow";
import type { TrendingShow } from "@/lib/discover";
import { showHref } from "@/lib/routes";

/**
 * The home's Discover row: this week's trending shows the viewer has not
 * shelved or logged (lib/discover), posters only (the title is each link's
 * accessible name), each opening the show page. Nothing to show: no section
 * at all.
 */
export default function DiscoverRow({ shows }: { shows: TrendingShow[] }) {
  return (
    <PosterRowSection
      id="discover"
      heading="Discover"
      data-discover
      items={shows.map((show) => ({
        key: show.tmdbId,
        href: showHref(show.tmdbId),
        posterUrl: show.posterUrl,
        label: show.title,
      }))}
    />
  );
}
