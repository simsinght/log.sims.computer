import Link from "next/link";
import { EyeOverDate, SeasonProgress } from "@/components/WatchedMarkers";
import { seasonHref } from "@/lib/routes";
import type { TmdbSeasonSummary } from "@/lib/tmdb";
import type { EpisodeRef } from "@/lib/nextEpisode";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";
import { Poster, THUMB_POSTER_BOX } from "@/components/ui/Poster";
import { seasonCountLine, seasonWatchedCounts } from "@/lib/seasonCounts";
import FinishedDate from "@/components/FinishedDate";
import type { Finishes } from "@/lib/seasonFinish";

/**
 * The show page's seasons as a list (its "dropdown" view; the default is the
 * poster row, src/components/SeasonsSection.tsx): one flat row per season (small poster, name,
 * episode count, watched progress) linking to that season's page. The
 * progress counts against the season's aired episodes (`aired`, from
 * airedEpisodeCounts in src/lib/showLog.ts), so a season still airing reads
 * "Watched" once every aired episode is logged, as its own page does; the
 * row's "10 episodes" stays TMDB's full count. A watched season's mark is
 * the episode rows' (EyeOverDate): the green eye over when you finished it
 * ("Oct 22, 2021", src/lib/seasonFinish.ts; streamed in; an empty line when
 * unknown, so every watched row's eye sits in the same place), the gap
 * between them level with the chevron's centre.
 */
export default function SeasonList({
  tmdbId,
  seasons,
  watched,
  aired,
  finishes,
}: {
  tmdbId: number;
  seasons: TmdbSeasonSummary[];
  watched: EpisodeRef[];
  // Aired episodes per season number; a season missing: its episodeCount.
  aired: Record<number, number>;
  // The account's own finish dates (absent signed out).
  finishes?: Promise<Finishes>;
}) {
  const watchedCounts = seasonWatchedCounts(watched);

  return (
    <ul className="divide-y divide-gray-800/70">
      {seasons.map((season) => {
        const watchedCount = watchedCounts.get(season.seasonNumber) ?? 0;
        const episodeCount = aired[season.seasonNumber] ?? season.episodeCount;
        const line = seasonCountLine(season);
        const done = episodeCount > 0 && watchedCount >= episodeCount;
        return (
        <li key={season.seasonNumber}>
          <Link
            href={seasonHref(tmdbId, season.seasonNumber)}
            prefetch={false}
            className="press-row group -mx-2 flex items-center gap-3 rounded-md px-2 py-2.5"
          >
            <Poster url={season.posterUrl} sizes="40px" box={THUMB_POSTER_BOX} fallback={null} />
            <span className="flex min-w-0 flex-1 items-end gap-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium group-hover:text-white">
                  {season.name}
                </span>
                <span className="block text-sm text-gray-500">{line}</span>
              </span>
              {done ? (
                // Centred in the row with the gap between eye and date on
                // the row's middle, level with the chevron's centre: the
                // bottom padding is the eye line's height less the date
                // line's (EyeOverDate: 1.203125rem over 1rem), so the two
                // halves around the gap are the same height.
                <span className="flex shrink-0 flex-col items-end self-center pb-[0.203125rem] text-right">
                  <EyeOverDate>
                    <FinishedDate finishes={finishes} season={season.seasonNumber} />
                  </EyeOverDate>
                </span>
              ) : (
                <span className="self-center">
                  <SeasonProgress
                    watchedCount={watchedCount}
                    episodeCount={episodeCount}
                    shownTotal={season.episodeCount}
                  />
                </span>
              )}
            </span>
            <ChevronRightIcon className="h-4 w-4 shrink-0 text-gray-600" />
          </Link>
        </li>
        );
      })}
    </ul>
  );
}
