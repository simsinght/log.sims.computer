import Link from "next/link";
import { SeasonProgress } from "@/components/WatchedMarkers";
import { seasonHref } from "@/lib/routes";
import type { TmdbSeasonSummary } from "@/lib/tmdb";
import type { EpisodeRef } from "@/lib/nextEpisode";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";
import { Poster, THUMB_POSTER_BOX } from "@/components/ui/Poster";

/**
 * The show page's seasons: one flat row per season (small poster, name,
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
  const watchedCounts = new Map<number, number>();
  for (const key of new Set(
    watched.map((w) => `${w.seasonNumber}-${w.episodeNumber}`),
  )) {
    const s = Number(key.split("-")[0]);
    watchedCounts.set(s, (watchedCounts.get(s) ?? 0) + 1);
  }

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
                {[
                  season.airYear,
                  season.episodeCount > 0
                    ? `${season.episodeCount} ${season.episodeCount === 1 ? "episode" : "episodes"}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            <SeasonProgress
              watchedCount={watchedCounts.get(season.seasonNumber) ?? 0}
              episodeCount={aired[season.seasonNumber] ?? season.episodeCount}
            />
            <ChevronRightIcon className="h-4 w-4 shrink-0 text-gray-600" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
