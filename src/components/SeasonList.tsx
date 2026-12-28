import Link from "next/link";
import { SeasonProgress } from "@/components/WatchedMarkers";
import { seasonHref } from "@/lib/routes";
import type { TmdbSeasonSummary } from "@/lib/tmdb";
import type { EpisodeRef } from "@/lib/nextEpisode";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";
import { Poster, THUMB_POSTER_BOX } from "@/components/ui/Poster";
import { seasonCountLine, seasonWatchedCounts } from "@/lib/seasonCounts";

/**
 * The show page's seasons as a list (its "dropdown" view; the default is the
 * poster row, src/components/SeasonsSection.tsx): one flat row per season (small poster, name,
 * episode count, watched progress) linking to that season's page. The
 * progress counts against the season's aired episodes (`aired`, from
 * airedEpisodeCounts in src/lib/showLog.ts), so a season still airing reads
 * "Watched" once every aired episode is logged, as its own page does; the
 * row's "10 episodes" stays TMDB's full count.
 */
export default function SeasonList({
  tmdbId,
  seasons,
  watched,
  aired,
}: {
  tmdbId: number;
  seasons: TmdbSeasonSummary[];
  watched: EpisodeRef[];
  // Aired episodes per season number; a season missing: its episodeCount.
  aired: Record<number, number>;
}) {
  const watchedCounts = seasonWatchedCounts(watched);

  return (
    <ul className="divide-y divide-gray-800/70">
      {seasons.map((season) => (
        <li key={season.seasonNumber}>
          <Link
            href={seasonHref(tmdbId, season.seasonNumber)}
            prefetch={false}
            className="press-row group -mx-2 flex items-center gap-3 rounded-md px-2 py-2.5"
          >
            <Poster url={season.posterUrl} sizes="40px" box={THUMB_POSTER_BOX} fallback={null} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium group-hover:text-white">
                {season.name}
              </span>
              <span className="block text-sm text-gray-500">
                {seasonCountLine(season)}
              </span>
            </span>
            <SeasonProgress
              watchedCount={watchedCounts.get(season.seasonNumber) ?? 0}
              episodeCount={aired[season.seasonNumber] ?? season.episodeCount}
              shownTotal={season.episodeCount}
            />
            <ChevronRightIcon className="h-4 w-4 shrink-0 text-gray-600" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
