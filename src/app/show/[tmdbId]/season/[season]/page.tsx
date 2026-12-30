import { seasonFullyWatched } from "@/lib/fullyWatched";
import { Suspense } from "react";
import TmdbImage from "@/components/ui/TmdbImage";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getSeasonCredits,
  seasonGuestRow,
  getSeasonEpisodes,
  getShowDetail,
  isConfigured,
  isSlowDown,
  tmdbImageUrl,
  type ShowCredits,
  type TmdbPerson,
} from "@/lib/tmdb";
import PeopleRow from "@/components/PeopleRow";
import SlowDown from "@/components/SlowDown";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import ClampedText from "@/components/ClampedText";
import CopyHold from "@/components/CopyHold";
import ShareButton from "@/components/ShareButton";
import { errFields } from "@/lib/errors";
import EpisodeList from "@/components/EpisodeList";
import FavoriteButton from "@/components/FavoriteButton";
import { favoriteEpisodes, favoriteRkey } from "@/lib/favorites";
import { SeasonProgress } from "@/components/WatchedMarkers";
import { NotesHere, WatchedBy } from "@/components/ShowNotes";
import { WATCHED_BY_ENABLED } from "@/lib/notesHere";
import { getShowWatchState } from "@/lib/showState";
import { getShowDiaryWatches } from "@/lib/showNotes";
import { firstWatchedAt } from "@/lib/watchIndex";
import { parseRouteInt, seasonHref, showHref } from "@/lib/routes";
import {
  episodeRows,
  rowFallbackArt,
  seasonEpisodeCounts,
  todayIso,
} from "@/lib/showPages";
import { requireAgent } from "@/lib/requireAuth";
import { Page } from "@/components/ui/Page";
import PosterLightbox from "@/components/PosterLightbox";
import HeroBackdrop, { HERO_BACKDROP_SIZE, type HeroDim } from "@/components/HeroBackdrop";
import { SHOW_HERO_POSTER_BOX, SHOW_HERO_PULL, SHOW_HERO_TEXT_DROP } from "@/components/showHero";
import { pickShowBackdropState } from "@/lib/showBackdrop";
import BackdropSettle from "@/components/BackdropSettle";
import { pickSeasonArtState } from "@/lib/seasonBackdrop";
import { showSeasonText } from "@/lib/seasonTitle";
import { CrumbLink } from "@/components/ui/CrumbLink";
import RatingButton from "@/components/RatingButton";
import { lastAiredDate, ratingFor, remainingEpisodes } from "@/lib/ratingState";
import { aired } from "@/lib/showLog";

export const dynamic = "force-dynamic";

/**
 * The header (both kept): "hero", the show page's (HeroBackdrop: the
 * backdrop tall, up under the status bar, a touch toned down, a long fade;
 * the season's poster larger at the left over the fade; another of the
 * show's backdrops when the default is the season poster's art again,
 * src/lib/showBackdrop.ts), or "poster", the header before it (a dim
 * 192px backdrop, the 96px poster). A preview build can swap these per
 * request.
 */
// seasonArt: the season's own key art by upload date (src/lib/seasonBackdrop.ts).
type SeasonHeaderChoice = { layout: "hero" | "poster"; dim: HeroDim; backdrop: "pick" | "default"; fresh: boolean; seasonArt: boolean };
const SEASON_HEADER_CHOICE: SeasonHeaderChoice = { layout: "hero", dim: 1, backdrop: "pick", fresh: true, seasonArt: true };

export default async function SeasonPage({
  params,
}: {
  params: Promise<{ tmdbId: string; season: string }>;
}) {
  // Signed-in only (middleware redirects first; this also catches a cookie
  // whose OAuth session was wiped by a restart).
  const agent = await requireAgent();
  const { tmdbId: rawId, season: rawSeason } = await params;
  const tmdbId = parseRouteInt(rawId, 1);
  const seasonNumber = parseRouteInt(rawSeason, 0);
  if (tmdbId === null || seasonNumber === null || !isConfigured()) notFound();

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

  // The diary read behind the Notes section, started here and not awaited: it
  // also gives the rows each episode's first-watched date, which stream in
  // after the page (the first read after a restart builds the watch index).
  // Never rejects.
  const diary = getShowDiaryWatches(tmdbId, "notes");
  const firstWatched = diary.then((ws) =>
    firstWatchedAt(ws.filter((w) => w.season === seasonNumber)),
  );

  // The season's cast and crew, started alongside the episodes and not
  // awaited: they stream into their own Suspense boundary, so they never hold
  // up the list. Never rejects; no section when TMDB has neither or fails.
  const credits = getSeasonCredits(tmdbId, seasonNumber).catch((err): ShowCredits => {
    if (!isSlowDown(err)) {
      console.error("[season] credits failed; rendering without them", {
        tmdbId,
        season: seasonNumber,
        ...errFields(err),
      });
    }
    return { cast: [], crew: [] };
  });

  const choice = SEASON_HEADER_CHOICE;
  const hero = choice.layout === "hero";
  // The poster beside the title: the season's, else the show's (as the
  // backdrop pick compares against what is on screen).
  const shownPosterPath = season.posterPath ?? show.posterPath;

  let slowedDown = false;
  const ratingSubject = { tmdbId, season: seasonNumber, episode: null };
  const episodesP = getSeasonEpisodes(tmdbId, seasonNumber).catch((err) => {
      if (isSlowDown(err)) {
        slowedDown = true;
        return null;
      }
      console.error("[season] episodes failed; rendering error state", {
        tmdbId,
        season: seasonNumber,
        ...errFields(err),
      });
      return null;
  });
  const [state, episodes, rating, showBackdrop, seasonArt] = await Promise.all([
    getShowWatchState(tmdbId, "season"),
    episodesP,
    ratingFor(agent, ratingSubject),
    hero && choice.backdrop === "pick"
      ? pickShowBackdropState({ ...show, posterPath: shownPosterPath }, { fresh: choice.fresh })
      : Promise.resolve({ path: show.backdropPath, settled: true }),
    // The season's own key art, when one can be told by its upload date
    // (src/lib/seasonBackdrop.ts); else the choice above stands.
    hero && choice.backdrop === "pick" && choice.seasonArt
      ? episodesP.then((eps) =>
          pickSeasonArtState(show, season, eps ? eps.map((e) => e.airDate) : [season.airDate]),
        )
      : Promise.resolve({ path: null, settled: true }),
  ]);
  const heroBackdrop = {
    path: seasonArt.path ?? showBackdrop.path,
    settled: seasonArt.settled && (seasonArt.path !== null || showBackdrop.settled),
  };
  // The hero's picture, whichever was chosen, at the hero's size
  // (HERO_BACKDROP_SIZE, not "original").
  const heroBackdropUrl = tmdbImageUrl(heroBackdrop.path ?? show.backdropPath, HERO_BACKDROP_SIZE) ?? show.backdropUrl;
  // The rating sheet's date picker "Air date": the season's last aired episode.
  const seasonAir = lastAiredDate(episodes, todayIso());
  // Every aired episode of the season logged: the sheet offers no dates and
  // the control reads Review (src/lib/fullyWatched.ts).
  const seasonDone = seasonFullyWatched(seasonNumber, episodes, state.watched, todayIso());
  const seasonRemaining = remainingEpisodes(episodes, state.watched, seasonNumber, todayIso());

  const watchedHere = new Set(
    state.watched
      .filter((w) => w.seasonNumber === seasonNumber)
      .map((w) => w.episodeNumber),
  ).size;
  // "N of M watched" counts against the aired episodes (by their air dates,
  // as seasonDone does; specials, or episodes that failed to load: TMDB's
  // full count), so a caught-up season still airing reads Watched. The show
  // page's season list derives the same from the show detail
  // (airedEpisodeCounts).
  const airedHere =
    seasonNumber >= 1 && episodes
      ? episodes.filter((e) => aired(e.airDate, todayIso())).length
      : season.episodeCount;

  // Neighbouring seasons in the show's own order (specials last).
  const index = show.seasons.indexOf(season);
  const prevSeason = index > 0 ? show.seasons[index - 1] : null;
  const nextSeason =
    index < show.seasons.length - 1 ? show.seasons[index + 1] : null;

  // Header: the show's backdrop under the app header and the SEASON's
  // poster beside the title block, as the show page does with the show's.
  const posterUrl = tmdbImageUrl(season.posterPath, "w342") ?? show.posterUrl;
  // A season with a real title ("Book One: Water") still says which season.
  const titled =
    seasonNumber >= 1 && !/^season\s+\d+$/i.test(season.name.trim());

  return (
    <Page>
      {show.backdropUrl && hero && <HeroBackdrop url={heroBackdropUrl ?? show.backdropUrl} dim={choice.dim} />}
      {show.backdropUrl && hero && !heroBackdrop.settled && (
        <BackdropSettle tmdbId={show.tmdbId} season={seasonNumber} shown={heroBackdrop.path} />
      )}
      {show.backdropUrl && !hero && (
        <div className="hero-under-header relative h-48 w-full sm:h-64">
          <TmdbImage
            src={show.backdropUrl}
            art="wide"
            sizes="100vw"
            className="object-cover object-top opacity-40"
            priority
          />
          <div className="absolute inset-0 bg-gradient-to-t from-background to-transparent" />
        </div>
      )}

      <div className="container mx-auto max-w-3xl px-4 pb-16">
        <div className={show.backdropUrl ? (hero ? `relative ${SHOW_HERO_PULL}` : "relative -mt-7") : hero ? "pt-4" : "pt-8"}>
          <div className={hero ? "flex items-start gap-4" : "flex gap-4"}>
            {posterUrl && (
              <PosterLightbox
                url={posterUrl}
                largeUrl={tmdbImageUrl(season.posterPath, "w780") ?? tmdbImageUrl(show.posterPath, "w780")}
                alt={showSeasonText(show.title, season.name, " ")}
                {...(hero ? { box: SHOW_HERO_POSTER_BOX, sizes: "160px" } : {})}
              />
            )}
            <div className={`min-w-0 flex-1 ${hero && show.backdropUrl ? SHOW_HERO_TEXT_DROP : ""}`}>
              {/* Always the show's line, also when the season's name repeats
                  it: the way back to the show. */}
              <CrumbLink href={showHref(show.tmdbId)} className="w-fit max-w-full text-sm">
                {show.title}
              </CrumbLink>
              <CopyHold
                as="h1"
                label={season.name}
                items={[
                  { label: "Copy title", copy: season.name },
                  { label: "Copy show and season", copy: showSeasonText(show.title, season.name, " ") },
                ]}
                className={
                  hero
                    ? "mt-1 text-[26px] font-bold leading-tight tracking-tight [overflow-wrap:anywhere] sm:text-4xl"
                    : "mt-1 text-2xl font-bold leading-tight tracking-tight sm:text-3xl"
                }
              >
                {season.name}
              </CopyHold>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-500">
                <span>
                  {/* Each part whole on its line ("10 episodes" never splits),
                      the dot at the end of the part before it. */}
                  {[
                    titled ? `Season ${seasonNumber}` : null,
                    season.airYear,
                    season.episodeCount > 0
                      ? `${season.episodeCount} ${season.episodeCount === 1 ? "episode" : "episodes"}`
                      : null,
                  ]
                    .filter((p): p is string => Boolean(p))
                    .map((part, i, all) => (
                      <span key={i}>
                        <span className="whitespace-nowrap">
                          {part}
                          {i < all.length - 1 && " ·"}
                        </span>
                        {i < all.length - 1 && " "}
                      </span>
                    ))}
                </span>
                <SeasonProgress
                  watchedCount={watchedHere}
                  episodeCount={airedHere}
                  shownTotal={season.episodeCount}
                />
              </div>
              {state.signedIn && (
                // The heart, then your rating ("Log" until it has stars).
                // In the hero, the show page's gap (HERO_CONTROL_GAPS: 22px
                // edge to visible edge).
                <div className={`mt-3 flex items-center ${hero ? "gap-[18px]" : "gap-5"}`}>
                  <FavoriteButton
                    subject={{ tmdbId: show.tmdbId, season: seasonNumber, episode: null }}
                    title={show.title}
                    name={`${show.title} ${season.name}`}
                    initial={state.favorites.includes(
                      favoriteRkey({ tmdbId: show.tmdbId, season: seasonNumber, episode: null }),
                    )}
                  />
                  <RatingButton
                    subject={ratingSubject}
                    title={show.title}
                    subtitle={season.name}
                    initial={rating}
                    favorite={state.favorites.includes(favoriteRkey(ratingSubject))}
                    remaining={seasonRemaining}
                    airDate={seasonAir}
                    done={seasonDone}
                  />
                  {/* Trial: who you follow watched this season, at the row's
                      right end; nothing (and no space) without anyone. */}
                  {WATCHED_BY_ENABLED && (
                    <div className="-my-2.5 ml-auto flex">
                      <Suspense fallback={null}>
                        <WatchedBy tmdbId={show.tmdbId} season={seasonNumber} what={`${show.title} ${season.name}`} />
                      </Suspense>
                    </div>
                  )}
                </div>
              )}
            </div>
            {/* Level with the season's title (under the show's name; in the
                hero, after the column's drop), at the column's right edge;
                the 44px tap target is pulled back in. */}
            <ShareButton
              title={showSeasonText(show.title, season.name)}
              path={seasonHref(show.tmdbId, seasonNumber)}
              className={`-mx-[11px] -mb-[11px] ml-auto shrink-0 self-start p-[11px] ${hero && show.backdropUrl ? "mt-[75px]" : "mt-[17px]"}`}
            />
          </div>

          {season.overview && (
            <ClampedText
              text={season.overview}
              className="mt-4"
              hold={{ label: `${season.name}, synopsis`, items: [{ label: "Copy synopsis", copy: season.overview }] }}
            />
          )}
        </div>

        {/* Above the episodes, below the header; the show page's row. */}
        <Suspense fallback={null}>
          <SeasonPeople
            credits={credits}
            guests={(cast) => seasonGuestRow(show.tmdbId, seasonNumber, cast)}
          />
        </Suspense>

        <div className="mt-6">
          {episodes === null && slowedDown ? (
            <p className="text-sm text-gray-500">{SLOW_DOWN_MESSAGE}</p>
          ) : episodes === null ? (
            <p className="text-sm text-red-300">Couldn&apos;t load episodes.</p>
          ) : (
            <EpisodeList
              tmdbId={show.tmdbId}
              title={show.title}
              year={show.year}
              seasonNumber={seasonNumber}
              episodes={episodeRows(episodes)}
              favoriteEpisodes={favoriteEpisodes(state.favorites, seasonNumber)}
              {...rowFallbackArt(show)}
              watched={state.watched}
              seasonEpisodeCounts={seasonEpisodeCounts(show.seasons)}
              signedIn={state.signedIn}
              today={todayIso()}
              firstWatched={firstWatched}
            />
          )}
        </div>

        {/* After the episodes, above the season links that close the page;
            streams in (the first read builds the diary index). */}
        <Suspense fallback={null}>
          <NotesHere tmdbId={show.tmdbId} season={seasonNumber} diary={diary} />
        </Suspense>

        {(prevSeason || nextSeason) && (
          <nav className="mt-8 flex justify-between gap-4 border-t border-gray-800/70 pt-4 text-sm">
            {prevSeason ? (
              <Link
                href={seasonHref(show.tmdbId, prevSeason.seasonNumber)}
                prefetch={false}
                className="text-gray-400 transition-colors hover:text-white"
              >
                &larr; {prevSeason.name}
              </Link>
            ) : (
              <span />
            )}
            {nextSeason && (
              <Link
                href={seasonHref(show.tmdbId, nextSeason.seasonNumber)}
                prefetch={false}
                className="text-right text-gray-400 transition-colors hover:text-white"
              >
                {nextSeason.name} &rarr;
              </Link>
            )}
          </nav>
        )}
      </div>
    </Page>
  );
}

async function SeasonPeople({
  credits,
  guests,
}: {
  credits: Promise<ShowCredits>;
  // The season's guest stars minus the cast as shown.
  guests: (cast: TmdbPerson[]) => TmdbPerson[];
}) {
  const { cast, crew } = await credits;
  return (
    <PeopleRow
      idPrefix="season-people"
      groups={[
        { id: "cast", label: "Cast", people: cast },
        { id: "support", label: "Support", people: guests(cast) },
        { id: "crew", label: "Crew", people: crew },
      ]}
    />
  );
}
