import Image from "next/image";
import Link from "next/link";
import EpisodeList from "@/components/EpisodeList";
import type { EpisodeRef } from "@/lib/nextEpisode";
import type { PersonEpisode, PersonShowEpisodes, ShowDetail } from "@/lib/tmdb";
import { tmdbImageUrl } from "@/lib/tmdb";
import { firstWatchedAt, type EpisodeWatch } from "@/lib/watchIndex";
import { initials } from "@/lib/format";
import { showHref } from "@/lib/routes";
import { rowFallbackArt, seasonEpisodeCounts } from "@/lib/showPages";

// Same thumbnail size as a season page's rows (showPages' episodeRows).
const ROW_STILL_SIZE = "w300";

// The filter is for someone in a handful of a show's episodes. When their
// share of the show's episodes (real seasons only, as TMDB counts them) is
// above this, the plain show page serves better, so the filter is dropped.
// 0.5: at most half.
export const PERSON_FILTER_MAX_SHARE = 0.5;

type EpisodeGroup = {
  seasonNumber: number;
  name: string;
  episodes: PersonEpisode[];
};

/**
 * The person's episodes of this show, grouped by season in the show's own
 * order, keeping only seasons the show page knows (an episode in any other
 * would 404). null when there is nothing worth filtering to: no episodes
 * left, or more than PERSON_FILTER_MAX_SHARE of the show's.
 */
export function personEpisodeGroups(
  show: ShowDetail,
  episodes: PersonEpisode[],
): EpisodeGroup[] | null {
  const groups = show.seasons
    .map((s) => ({
      seasonNumber: s.seasonNumber,
      name: s.name,
      episodes: episodes.filter((e) => e.seasonNumber === s.seasonNumber),
    }))
    .filter((g) => g.episodes.length > 0);
  if (groups.length === 0) return null;

  const real = (n: number) => n >= 1;
  const showTotal = show.seasons
    .filter((s) => real(s.seasonNumber))
    .reduce((n, s) => n + s.episodeCount, 0);
  const theirs = groups
    .filter((g) => real(g.seasonNumber))
    .reduce((n, g) => n + g.episodes.length, 0);
  return theirs <= showTotal * PERSON_FILTER_MAX_SHARE ? groups : null;
}

/**
 * On the show page with `?with=<personId>`: a banner naming the person (with
 * a × that clears the filter) over just the episodes they're in, as the same
 * rows — and Log / Watched controls — a season page has. Clearing replaces
 * the history entry, so swiping back from the plain show page returns to the
 * person page rather than to this filtered view.
 */
export default function PersonEpisodes({
  show,
  filter,
  groups,
  watched,
  signedIn,
  today,
  diary,
}: {
  show: ShowDetail;
  filter: PersonShowEpisodes;
  groups: EpisodeGroup[];
  watched: EpisodeRef[];
  signedIn: boolean;
  today: string;
  diary: Promise<EpisodeWatch[]>;
}) {
  const count = groups.reduce((n, g) => n + g.episodes.length, 0);
  const counts = seasonEpisodeCounts(show.seasons);
  const art = rowFallbackArt(show);

  return (
    <section className="mt-6" aria-labelledby="person-episodes-heading">
      <div className="flex items-center gap-3 rounded-lg bg-[#141414] py-1.5 pl-2 pr-1">
        <div className="relative h-10 w-10 shrink-0 overflow-hidden rounded-full bg-[#1c1c1c]">
          {filter.profileUrl ? (
            <Image
              src={filter.profileUrl}
              alt=""
              fill
              sizes="40px"
              className="object-cover"
            />
          ) : (
            <span
              aria-hidden
              className="flex h-full items-center justify-center text-xs font-medium text-gray-500"
            >
              {initials(filter.name)}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <h2
            id="person-episodes-heading"
            className="truncate text-sm leading-5"
          >
            Episodes with <span className="font-semibold">{filter.name}</span>
          </h2>
          <p className="truncate text-xs leading-4 text-gray-500">
            {[
              filter.roles.join(", "),
              `${count} ${count === 1 ? "episode" : "episodes"}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <Link
          href={showHref(show.tmdbId)}
          replace
          prefetch={false}
          aria-label="Show all episodes"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-gray-400 transition-colors hover:text-white active:bg-white/10"
        >
          <svg
            viewBox="0 0 24 24"
            aria-hidden
            className="h-5 w-5"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </Link>
      </div>

      {groups.map((g) => (
        <div key={g.seasonNumber} className="mt-2">
          {groups.length > 1 && (
            <h3 className="mb-1 mt-4 text-xs font-semibold uppercase tracking-wide text-gray-500">
              {g.name}
            </h3>
          )}
          <EpisodeList
            tmdbId={show.tmdbId}
            title={show.title}
            year={show.year}
            seasonNumber={g.seasonNumber}
            episodes={g.episodes.map((e) => ({
              episodeNumber: e.episodeNumber,
              name: e.name,
              airDate: e.airDate,
              runtime: e.runtime,
              stillUrl: tmdbImageUrl(e.stillPath, ROW_STILL_SIZE),
            }))}
            {...art}
            watched={watched}
            seasonEpisodeCounts={counts}
            signedIn={signedIn}
            today={today}
            firstWatched={diary.then((ws) =>
              firstWatchedAt(ws.filter((w) => w.season === g.seasonNumber)),
            )}
          />
        </div>
      ))}
    </section>
  );
}
