import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getEpisodeDetail,
  getSeasonEpisodes,
  getShowDetail,
  isConfigured,
  isSlowDown,
  tmdbImageUrl,
  type EpisodeDetail,
  type TmdbEpisode,
} from "@/lib/tmdb";
import SlowDown from "@/components/SlowDown";
import { errFields } from "@/lib/errors";
import EpisodeArt from "@/components/EpisodeArt";
import ShareButton from "@/components/ShareButton";
import EpisodeTitleRow, {
  type SharePlacement,
} from "@/components/EpisodeTitleRow";
import { favoriteRkey } from "@/lib/favorites";
import PeopleRow from "@/components/PeopleRow";
import ClampedText from "@/components/ClampedText";
import CopyHold from "@/components/CopyHold";
import { EpisodeNote, NotesHere, WatchedBy } from "@/components/ShowNotes";
import { WATCHED_BY_ENABLED } from "@/lib/notesHere";
import { getShowWatchState } from "@/lib/showState";
import { adjacentEpisodes } from "@/lib/episodeNav";
import {
  episodeHref,
  parseRouteInt,
  seasonHref,
  showHref,
} from "@/lib/routes";
import { seasonEpisodeCounts, todayIso } from "@/lib/showPages";
import { airDateLabel, formatRuntime } from "@/lib/format";
import type { EpisodeRef } from "@/lib/nextEpisode";
import { requireAgent } from "@/lib/requireAuth";
import { LOG_PILL_WIDTH, iconsFootprint } from "@/components/WatchedMarkers";
import { Page } from "@/components/ui/Page";
import { episodeTitlePrefix, showAndSeason } from "@/lib/seasonTitle";
import { CrumbLink } from "@/components/ui/CrumbLink";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";
import ShowTitleLogo from "@/components/ShowTitleLogo";
import { pickShowLogo } from "@/lib/showLogo";

export const dynamic = "force-dynamic";

// The header spans the max-w-3xl column (768px); w1280 covers that at ~1.7x
// and a full-width phone at 3x, without pulling a 4K original upstream.
const HEADER_IMAGE_SIZE = "w1280";

// The server's guess at the heart's placement (see EpisodeTitleRow), so
// a full page load usually paints the right one before EpisodeTitleRow
// measures it. Tuned for a 402px phone (the owner's iPhone): the bold 20px
// title runs ~9.6px a character in a 370px column; the log control is the
// pill (LOG_PILL_WIDTH), the icons
// (the heart, 22px; nothing signed out) plus a 12px gap. Inline when the title fits on one line beside the
// icon, or wraps to the same number of lines either way. Signed out there is
// no pill.
function guessSharePlacement(title: string, signedIn: boolean): SharePlacement {
  const column = 370;
  const control = signedIn ? LOG_PILL_WIDTH : 0;
  const icons = iconsFootprint(signedIn);
  const inlineWidth = column - (control + 12 + icons) - 8;
  const stackedWidth = column - Math.max(control, icons) - 8;
  const width = title.length * 9.6;
  if (width <= inlineWidth) return "inline";
  return Math.ceil(width / inlineWidth) <= Math.ceil(width / stackedWidth)
    ? "inline"
    : "stacked";
}

function NeighbourLink({
  tmdbId,
  target,
  name,
  direction,
}: {
  tmdbId: number;
  target: EpisodeRef;
  name: string | null;
  direction: "prev" | "next";
}) {
  const label = `S${target.seasonNumber}E${target.episodeNumber}`;
  return (
    <Link
      href={episodeHref(tmdbId, target.seasonNumber, target.episodeNumber)}
      prefetch={false}
      rel={direction}
      className={`group min-w-0 flex-1 ${direction === "next" ? "text-right" : ""}`}
    >
      <span className="block text-xs text-gray-500">
        {direction === "prev" ? `← Previous · ${label}` : `Next · ${label} →`}
      </span>
      {name && (
        <span className="block truncate text-sm text-gray-300 group-hover:text-white">
          {name}
        </span>
      )}
    </Link>
  );
}

/**
 * The show's name in the breadcrumb as its title art (its TMDB logo,
 * src/lib/showLogo.ts: the show page's picker, cache and dark-logo rule)
 * when it has one that reads on the dark page; else the text crumb. Modest:
 * it names the parent, not the page (at most EPISODE_LOGO_MAX_HEIGHT tall
 * and 60% of the row; the text title until the art has loaded). Still a
 * link to the show, named by its title.
 */
const EPISODE_SHOW_LOGO = true;
const EPISODE_LOGO_MAX_HEIGHT = 36;

async function ShowCrumbLogo({
  show,
  text,
  href,
  className = "mr-1.5",
}: {
  show: { tmdbId: number; title: string; originalLanguage: string | null };
  text: string;
  href: string;
  className?: string;
}) {
  const logo = await pickShowLogo(show);
  if (!logo) {
    return (
      <CrumbLink href={href} className={className}>
        {text}
      </CrumbLink>
    );
  }
  return (
    <Link
      href={href}
      prefetch={false}
      className={`${className} flex min-w-0 max-w-[60%] shrink-0 items-end gap-0.5 transition-opacity hover:opacity-80`}
    >
      <ShowTitleLogo logo={logo} title={show.title} maxHeight={EPISODE_LOGO_MAX_HEIGHT} />
      <ChevronRightIcon className="mb-[3px] h-3.5 w-3.5 shrink-0 text-gray-600" />
    </Link>
  );
}

export default async function EpisodePage({
  params,
}: {
  params: Promise<{ tmdbId: string; season: string; episode: string }>;
}) {
  // Signed-in only (middleware redirects first; this also catches a cookie
  // whose OAuth session was wiped by a restart).
  await requireAgent();
  const p = await params;
  const tmdbId = parseRouteInt(p.tmdbId, 1);
  const seasonNumber = parseRouteInt(p.season, 0);
  const episodeNumber = parseRouteInt(p.episode, 0);
  if (
    tmdbId === null ||
    seasonNumber === null ||
    episodeNumber === null ||
    !isConfigured()
  ) {
    notFound();
  }

  let show;
  try {
    show = await getShowDetail(tmdbId);
  } catch (err) {
    // A guest out of TMDB lookups for the minute: a calm page, not a 404.
    if (isSlowDown(err)) return <SlowDown />;
    notFound();
  }
  const season = show.seasons.find((s) => s.seasonNumber === seasonNumber);
  if (!season) notFound();

  // The season list (cached, and usually already fetched by the home or the
  // season page) settles whether the episode exists and gives its neighbours;
  // only then is the episode itself fetched for its credits, so a bad URL costs
  // no extra TMDB call. Either fetch may fail without the other.
  let slowedDown = false;
  const loadEpisode = async () => {
    const seasonEpisodes = await getSeasonEpisodes(tmdbId, seasonNumber).catch(
      (err): TmdbEpisode[] | null => {
        if (isSlowDown(err)) {
          slowedDown = true;
          return null;
        }
        console.error("[episode] season episodes failed", {
          tmdbId,
          season: seasonNumber,
          ...errFields(err),
        });
        return null;
      },
    );
    if (
      seasonEpisodes &&
      !seasonEpisodes.some((e) => e.episodeNumber === episodeNumber)
    ) {
      return { seasonEpisodes, detail: null };
    }
    const detail = await getEpisodeDetail(
      tmdbId,
      seasonNumber,
      episodeNumber,
    ).catch((err): EpisodeDetail | null => {
      if (isSlowDown(err)) {
        slowedDown = true;
        return null;
      }
      console.error("[episode] episode detail failed", {
        tmdbId,
        season: seasonNumber,
        episode: episodeNumber,
        ...errFields(err),
      });
      return null;
    });
    return { seasonEpisodes, detail };
  };
  const [state, { seasonEpisodes, detail }] = await Promise.all([
    getShowWatchState(tmdbId, "episode"),
    loadEpisode(),
  ]);

  const listed =
    seasonEpisodes?.find((e) => e.episodeNumber === episodeNumber) ?? null;
  if (seasonEpisodes && !listed) notFound();
  const episode: TmdbEpisode | null = detail ?? listed;
  if (!episode && slowedDown) return <SlowDown />;
  if (!episode) notFound();

  const name = episode.name.trim() || `Episode ${episodeNumber}`;
  const label = `S${seasonNumber}E${episodeNumber}`;
  const crumb = showAndSeason(show.title, season.name);
  // The title's own prefix: "E1" under a "Season 1" breadcrumb.
  const prefix = episodeTitlePrefix(season.name, seasonNumber, episodeNumber);
  const today = todayIso();
  const meta = [airDateLabel(episode.airDate, today), formatRuntime(episode.runtime)]
    .filter(Boolean)
    .join(" · ");

  const { prev, next } = adjacentEpisodes(
    show.seasons,
    seasonEpisodes?.map((e) => e.episodeNumber) ?? [episodeNumber],
    { seasonNumber, episodeNumber },
  );
  // Neighbour titles are known when they sit in this season.
  const nameOf = (ref: EpisodeRef | null) =>
    ref && ref.seasonNumber === seasonNumber
      ? (seasonEpisodes?.find((e) => e.episodeNumber === ref.episodeNumber)
          ?.name ?? null)
      : null;

  return (
    <Page>
      <div className="container mx-auto max-w-3xl pb-16 sm:px-4 sm:pt-6">
        {/* The still's bottom fades into the page (the show and season
            heroes' gradient, over the bottom 30% only, darker through its
            lower half so the text on it reads over a bright still), and the
            breadcrumb and Share sit on that fade as one row: Show › Season ›
            on the left, Share (plain icon) at the right gutter. The row hangs
            8px below the image's edge so it sits ~5px over the title, as the
            season page's show line does. */}
        <div className="relative">
          <EpisodeArt
            stillUrl={tmdbImageUrl(episode.stillPath, HEADER_IMAGE_SIZE)}
            backdropUrl={tmdbImageUrl(show.backdropPath, HEADER_IMAGE_SIZE)}
            posterUrl={show.posterUrl}
            sizes="(min-width: 768px) 768px, 100vw"
            priority
            className="hero-under-header sm:rounded-lg"
          />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[30%] bg-gradient-to-t from-background via-background/70 to-transparent sm:rounded-b-lg" />
          <div className="pointer-events-none absolute inset-x-0 -bottom-2 flex items-center gap-3 px-4 sm:px-3">
            {/* Show › Season ›; a season named after the show ("Show 2")
                stands alone. A long show title is what truncates. */}
            <p className="pointer-events-auto flex min-w-0 flex-1 items-end text-sm text-gray-400">
              {crumb.show &&
                (EPISODE_SHOW_LOGO ? (
                  // The text crumb first; the logo streams in over it when
                  // it is ready (the row sits over the still, so nothing
                  // below moves).
                  <Suspense
                    fallback={
                      <CrumbLink href={showHref(show.tmdbId)} className="mr-1.5">
                        {crumb.show}
                      </CrumbLink>
                    }
                  >
                    <ShowCrumbLogo show={show} text={crumb.show} href={showHref(show.tmdbId)} />
                  </Suspense>
                ) : (
                  <CrumbLink href={showHref(show.tmdbId)} className="mr-1.5">
                    {crumb.show}
                  </CrumbLink>
                ))}
              {!crumb.show && EPISODE_SHOW_LOGO && season.name === show.title ? (
                // A season named after the show (a miniseries): the logo
                // stands for it, still a link to the season.
                <Suspense
                  fallback={
                    <CrumbLink href={seasonHref(show.tmdbId, seasonNumber)}>{season.name}</CrumbLink>
                  }
                >
                  <ShowCrumbLogo show={show} text={season.name} href={seasonHref(show.tmdbId, seasonNumber)} className="" />
                </Suspense>
              ) : (
                <CrumbLink
                  href={seasonHref(show.tmdbId, seasonNumber)}
                  className={crumb.show ? "max-w-[70%] shrink-0" : ""}
                >
                  {season.name}
                </CrumbLink>
              )}
            </p>
            {/* The show and season pages' plain icon; its 44px tap target
                is pulled back in, so the glyph's edge is on the gutter. It
                rides 18px above the breadcrumb line, so there is air between
                it and the Log pill under it and the two tap targets don't
                overlap. */}
            <ShareButton
              title={`${show.title} — ${label} · ${name}`}
              path={episodeHref(show.tmdbId, seasonNumber, episodeNumber)}
              className="pointer-events-auto -m-[11px] shrink-0 -translate-y-[18px] p-[11px]"
            />
          </div>
        </div>

        <div className="px-4 sm:px-0">
          {/* Title and date/runtime as one block, with the Log
              control centred against it on the right rather than on a row of
              its own, and the heart beside it (or under it when the title
              takes two lines). */}
          <EpisodeTitleRow
            meta={
              <>
                {meta && <p className="text-sm text-gray-500">{meta}</p>}
                {/* Who you follow on tvlog watched it (the avatar stack; its
                    44px tap area hangs over the line without growing it). */}
                {state.signedIn && WATCHED_BY_ENABLED && (
                  <Suspense fallback={null}>
                    <WatchedBy
                      tmdbId={show.tmdbId}
                      season={seasonNumber}
                      episode={episodeNumber}
                      what={`${show.title} · S${seasonNumber}E${episodeNumber}`}
                      className="-my-3"
                    />
                  </Suspense>
                )}
              </>
            }
            initialPlacement={guessSharePlacement(
              `${prefix} · ${name}`,
              state.signedIn,
            )}
            favorite={
              state.signedIn
                ? {
                    subject: { tmdbId: show.tmdbId, season: seasonNumber, episode: episodeNumber },
                    title: show.title,
                    name: `${show.title} ${label}`,
                    initial: state.favorites.includes(
                      favoriteRkey({ tmdbId: show.tmdbId, season: seasonNumber, episode: episodeNumber }),
                    ),
                  }
                : null
            }
            log={
              state.signedIn
                ? {
                    tmdbId: show.tmdbId,
                    title: show.title,
                    year: show.year,
                    season: seasonNumber,
                    episode: episodeNumber,
                    episodeName: episode.name,
                    airDate: episode.airDate,
                    watched: state.watched,
                    seasonEpisodeCounts: seasonEpisodeCounts(show.seasons),
                  }
                : null
            }
          >
            <CopyHold
              as="h1"
              label={name}
              items={[
                { label: "Copy title", copy: name },
                { label: "Copy show and episode", copy: `${show.title} ${label} · ${name}` },
              ]}
              className="relative mt-1 break-words text-xl font-bold leading-tight tracking-tight sm:text-2xl"
            >
              <span className="text-gray-500">{prefix} · </span>
              {name}
              {/* The title on one line, unseen: EpisodeTitleRow measures it to
                  decide whether the heart fits beside the Log control. */}
              <span
                aria-hidden="true"
                className="pointer-events-none invisible absolute inset-0 select-none overflow-hidden"
              >
                <span data-title-probe className="whitespace-nowrap">
                  {prefix} · {name}
                </span>
              </span>
            </CopyHold>
          </EpisodeTitleRow>

          {/* Straight under the title/Log control: below the people lists it
              sat a long scroll down on a phone. */}
          {episode.overview && (
            <ClampedText
              text={episode.overview}
              className="mt-4"
              hold={{ label: `${name}, synopsis`, items: [{ label: "Copy synopsis", copy: episode.overview }] }}
            />
          )}

          {detail ? (
            <PeopleRow
              idPrefix="episode-people"
              // The same order as the show and season pages; an episode
              // opens on its Support (TMDB guest_stars) when it has any.
              groups={[
                { id: "cast", label: "Cast", people: detail.cast },
                { id: "support", label: "Support", people: detail.guestStars },
                { id: "crew", label: "Crew", people: detail.crew },
              ]}
              initialId="support"
            />
          ) : (
            <p className="mt-8 text-sm text-gray-500">
              Couldn&apos;t load the cast for this episode.
            </p>
          )}

          {/* Your own note(s) on this episode, below the cast row; streams in (the first read builds the diary index). */}
          {state.signedIn && (
            <Suspense fallback={null}>
              <EpisodeNote
                tmdbId={show.tmdbId}
                season={seasonNumber}
                episode={episodeNumber}
              />
            </Suspense>
          )}
          {/* Notes on this episode: Friends | You (friends' notes have a hard time budget). */}
          {state.signedIn && (
            <Suspense fallback={null}>
              <NotesHere tmdbId={show.tmdbId} season={seasonNumber} episode={episodeNumber} />
            </Suspense>
          )}

          {(prev || next) && (
            <nav
              aria-label="More episodes"
              className="mt-8 flex gap-4 border-t border-gray-800/70 pt-4"
            >
              {prev ? (
                <NeighbourLink
                  tmdbId={show.tmdbId}
                  target={prev}
                  name={nameOf(prev)}
                  direction="prev"
                />
              ) : (
                <span className="flex-1" />
              )}
              {next ? (
                <NeighbourLink
                  tmdbId={show.tmdbId}
                  target={next}
                  name={nameOf(next)}
                  direction="next"
                />
              ) : (
                <span className="flex-1" />
              )}
            </nav>
          )}
        </div>
      </div>
    </Page>
  );
}
