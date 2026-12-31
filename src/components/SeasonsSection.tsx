"use client";

import { useLayoutEffect, useState } from "react";
import SeasonList from "@/components/SeasonList";
import { PosterRow, type PosterRowItem } from "@/components/PosterRow";
import { SeasonProgress } from "@/components/WatchedMarkers";
import { sectionHeading } from "@/components/ui/headings";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { seasonHref } from "@/lib/routes";
import { seasonWatchedCounts, seasonCountLine } from "@/lib/seasonCounts";
import type { TmdbSeasonSummary } from "@/lib/tmdb";
import type { EpisodeRef } from "@/lib/nextEpisode";
import FinishedDate from "@/components/FinishedDate";
import type { Finishes } from "@/lib/seasonFinish";

export type SeasonsView = "row" | "list";

// The remembered view, per device (no server state). Read once on mount.
const VIEW_KEY = "tvlog.showSeasonsView";

// A row card: 112 wide (168 tall at 2:3). With the page's 16px inset and the
// row's 8px gap, three fit at a 402pt phone width and the fourth peeks in
// 26px, so the row reads as one that scrolls.
const SEASON_CARD_WIDTH = "w-[112px]";
const SEASON_CARD_SIZES = "112px";

/**
 * The show page's seasons: a heading, then either a sideways row of season
 * posters (the default) or the flat list (src/components/SeasonList.tsx).
 * The heading is the switch: a chevron beside it drops the row down into
 * the list and back. The choice is this device's (localStorage), read before
 * the first paint on a client navigation; on a full load the row shows until
 * hydration, then the list if that was the choice.
 *
 * The row's cards carry what the list rows do: the season's name, its year
 * and episode count, and the watched progress (SeasonProgress), each card a
 * link to its season page. `rowPosters` are the posters at the row's size
 * (TMDB's w342; the list's w185 thumbnails would blur at 112pt).
 */
export default function SeasonsSection({
  heading,
  tmdbId,
  seasons,
  rowPosters,
  watched,
  aired,
  finishes,
}: {
  // "Seasons", "5 Seasons", "More" (drawn in the section-heading caps).
  heading: string;
  tmdbId: number;
  seasons: TmdbSeasonSummary[];
  rowPosters: Record<number, string | null>;
  watched: EpisodeRef[];
  // Aired episodes per season number; a season missing: its episodeCount.
  aired: Record<number, number>;
  // The account's own finish dates (absent signed out).
  finishes?: Promise<Finishes>;
}) {
  const [view, setViewState] = useState<SeasonsView>("row");
  useLayoutEffect(() => {
    try {
      if (localStorage.getItem(VIEW_KEY) === "list") setViewState("list");
    } catch {}
  }, []);
  function toggle() {
    const next: SeasonsView = view === "row" ? "list" : "row";
    setViewState(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {}
  }

  const headingId = "show-seasons-heading";
  const counts = seasonWatchedCounts(watched);
  const items: PosterRowItem[] = seasons.map((season) => {
    const line = seasonCountLine(season);
    return {
      key: season.seasonNumber,
      href: seasonHref(tmdbId, season.seasonNumber),
      posterUrl: rowPosters[season.seasonNumber] ?? season.posterUrl,
      label: season.name,
      width: SEASON_CARD_WIDTH,
      caption: (
        <span className="block">
          <span className="block truncate text-sm font-medium leading-5 text-gray-200">{season.name}</span>
          {line && <span className="block truncate text-xs leading-4 text-gray-500">{line}</span>}
          <span className="mt-0.5 flex">
            <SeasonProgress
              watchedCount={counts.get(season.seasonNumber) ?? 0}
              episodeCount={aired[season.seasonNumber] ?? season.episodeCount}
              shownTotal={season.episodeCount}
              word={<FinishedDate finishes={finishes} season={season.seasonNumber} fallback="Watched" />}
            />
          </span>
        </span>
      ),
    };
  });

  return (
    <section aria-labelledby={headingId} className="mt-8" data-seasons-view={view}>
      {/* The whole heading row is the switch (44pt tall), the chevron at
          the page's right inset, lined up with the list rows' chevrons. Its
          margins take back the extra height: 8px to the row, as
          POSTER_ROW_HEADING_GAP. */}
      <h2 id={headingId} className="-mb-1 -mt-3">
        <button
          type="button"
          onClick={toggle}
          aria-expanded={view === "list"}
          aria-label={`${heading}, ${view === "list" ? "show as a row" : "show as a list"}`}
          className={`${sectionHeading} flex min-h-11 w-full items-center justify-between transition-colors hover:text-gray-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40`}
        >
          {heading}
          <ChevronDownIcon
            strokeWidth={2.5}
            className={`h-4 w-4 shrink-0 transition-transform ${view === "list" ? "rotate-180" : ""}`}
          />
        </button>
      </h2>
      {view === "row" ? (
        <PosterRow items={items} labelledBy={headingId} eager={4} sizes={SEASON_CARD_SIZES} />
      ) : (
        <SeasonList tmdbId={tmdbId} seasons={seasons} watched={watched} aired={aired} finishes={finishes} />
      )}
    </section>
  );
}
