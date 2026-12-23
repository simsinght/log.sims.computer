import { showFullyWatched } from "@/lib/fullyWatched";
import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  getSeasonEpisodes,
  getPersonShowEpisodes,
  getShowCredits,
  getShowDetail,
  tmdbImageUrl,
  isConfigured,
  isSlowDown,
  seasonGuestRow,
  type PersonShowEpisodes,
  type TmdbEpisode,
  type ShowCredits,
} from "@/lib/tmdb";
import SlowDown from "@/components/SlowDown";
import { errFields } from "@/lib/errors";
import WatchlistButton from "@/components/WatchlistButton";
import FavoriteButton from "@/components/FavoriteButton";
import AddToList from "@/components/AddToList";
import { favoriteEpisodes, favoriteRkey } from "@/lib/favorites";
import ShareButton from "@/components/ShareButton";
import ShowReferenceLinks from "@/components/ShowReferenceLinks";
import CopyHold from "@/components/CopyHold";
import SeasonList from "@/components/SeasonList";
import EpisodeList from "@/components/EpisodeList";
import PeopleRow from "@/components/PeopleRow";
import PersonEpisodes, {
  personEpisodeGroups,
} from "@/components/PersonEpisodes";
import { NotesHere, WatchedBy } from "@/components/ShowNotes";
import { WATCHED_BY_ENABLED } from "@/lib/notesHere";
import { getShowWatchState } from "@/lib/showState";
import { getShowDiaryWatches } from "@/lib/showNotes";
import { firstWatchedAt } from "@/lib/watchIndex";
import {
  SHOW_PERSON_PARAM,
  parseRouteInt,
  seasonHref,
  showHref,
} from "@/lib/routes";
import {
  episodeRows,
  rowFallbackArt,
  seasonEpisodeCounts,
  todayIso,
} from "@/lib/showPages";
import { requireAgent } from "@/lib/requireAuth";
import { Page } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";
import PosterLightbox from "@/components/PosterLightbox";
import RatingButton from "@/components/RatingButton";
import { airedEpisodeCounts, airedSeasonNumbers } from "@/lib/showLog";
import { ratingFor } from "@/lib/ratingState";

export const dynamic = "force-dynamic";

const showSectionHeading = `mb-2 ${sectionHeading}`;

export default async function ShowPage({
  params,
  searchParams,
}: {
  params: Promise<{ tmdbId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Signed-in only (middleware redirects first; this also catches a cookie
  // whose OAuth session was wiped by a restart).
  const agent = await requireAgent();
  const { tmdbId: raw } = await params;
  const tmdbId = parseRouteInt(raw, 1);
  if (tmdbId === null || !isConfigured()) notFound();
  // ?with=<personId>: only that person's episodes (from their page's Shows
  // row). Anything unusable is ignored and the plain page renders.
  const withRaw = (await searchParams)[SHOW_PERSON_PARAM];
  const withPerson =
    typeof withRaw === "string" ? parseRouteInt(withRaw, 1) : null;

  let show;
  try {
    show = await getShowDetail(tmdbId);
  } catch (err) {
    // A guest out of TMDB lookups for the minute: a calm page, not a 404.
    if (isSlowDown(err)) return <SlowDown />;
    notFound();
  }

  // A show with exactly one real season (specials don't count) lists that
  // season's episodes right here instead of making you tap through to it.
  const realSeasons = show.seasons.filter((s) => s.seasonNumber >= 1);
  const onlySeason = realSeasons.length === 1 ? realSeasons[0] : null;

  // The diary read behind the Notes section, started here and not awaited: it
  // also gives a one-season show's inline episode rows their first-watched
  // dates, which stream in after the page. Never rejects.
  const diary = getShowDiaryWatches(tmdbId, "notes");
  const firstWatched = onlySeason
    ? diary.then((ws) =>
        firstWatchedAt(
          ws.filter((w) => w.season === onlySeason.seasonNumber),
        ),
      )
    : undefined;

  // The account state, the cast and (for a one-season show) the episodes are
  // independent; none of them may take the page down.
  const [state, credits, inlineEpisodes, personFilter, rating] = await Promise.all([
    getShowWatchState(tmdbId, "show"),
    getShowCredits(tmdbId, show.creators).catch((err): ShowCredits => {
      console.error("[show] credits failed; rendering without them", {
        tmdbId,
        ...errFields(err),
      });
      return { cast: [], crew: [] };
    }),
    onlySeason
      ? getSeasonEpisodes(tmdbId, onlySeason.seasonNumber).catch(
          (err): TmdbEpisode[] | null => {
            console.error("[show] season episodes failed; listing seasons", {
              tmdbId,
              season: onlySeason.seasonNumber,
              ...errFields(err),
            });
            return null;
          },
        )
      : Promise.resolve(null),
    withPerson === null
      ? Promise.resolve(null)
      : getPersonShowEpisodes(withPerson, tmdbId).catch(
          (err): PersonShowEpisodes | null => {
            console.error("[show] person episodes failed; unfiltered", {
              tmdbId,
              person: withPerson,
              ...errFields(err),
            });
            return null;
          },
        ),
    ratingFor(agent, { tmdbId, season: null, episode: null }),
  ]);
  const favorites = new Set(state.favorites);
  // Every aired regular episode logged (src/lib/fullyWatched.ts): the sheet
  // offers no dates, the control reads Review, and the year line says
  // Watched even while the shelf item is still on Currently Watching (per-
  // episode logging never moves it; see the listState line below).
  const done = state.signedIn ? await showFullyWatched(show, state.watched, todayIso()) : false;
  const listState = state.listState === "watching" && done ? "watched" : state.listState;
  const showSubject = { tmdbId: show.tmdbId, season: null, episode: null };
  // The controls, two rows: the watchlist control and "add to list"
  // (src/components/AddToList.tsx); then the heart and your rating ("Log"
  // until there is one), heart first, as on the season page and in the
  // rating sheet. A watched show has no watchlist control: "add to list"
  // joins the second row rather than sit alone.
  const heartAndRating = (
    <>
      <FavoriteButton
        subject={showSubject}
        title={show.title}
        name={show.title}
        initial={favorites.has(favoriteRkey(showSubject))}
      />
      <RatingButton
        subject={showSubject}
        title={show.title}
        subtitle={show.year}
        initial={rating}
        favorite={favorites.has(favoriteRkey(showSubject))}
        marking={{ seasonLabels: airedSeasonNumbers(show, todayIso()), lastAirDate: show.lastAiredDate }}
        done={done}
      />
    </>
  );
  const addToList = <AddToList tmdbId={show.tmdbId} title={show.title} />;
  const watchlistRow = listState !== null && listState !== "watched";
  // The show's status, quiet, on the year line.
  const status = listState === "watching" ? "Watching" : listState === "watched" ? "Watched" : null;
  const yearLine = [show.year, status].filter(Boolean).join(" · ");

  // null (a regular, too many episodes, unknown person): the plain page.
  const personGroups = personFilter
    ? personEpisodeGroups(show, personFilter.episodes)
    : null;

  // Inline episodes replace that one season's row; anything else (specials)
  // still gets a row.
  const listedSeasons =
    onlySeason && inlineEpisodes
      ? show.seasons.filter((s) => s.seasonNumber !== onlySeason.seasonNumber)
      : show.seasons;
  const unfurled = Boolean(!personGroups && onlySeason && inlineEpisodes);

  const people = (
    <PeopleRow
      idPrefix="show-people"
      groups={[
        { id: "cast", label: "Cast", people: credits.cast },
        // Unfurled, the season page is out of the way, so its Support group
        // lives here too (from the season response fetched above; no request).
        ...(unfurled && onlySeason
          ? [
              {
                id: "support",
                label: "Support",
                people: seasonGuestRow(tmdbId, onlySeason.seasonNumber, credits.cast),
              },
            ]
          : []),
        { id: "crew", label: "Crew", people: credits.crew },
      ]}
    />
  );

  return (
    <Page>
      {show.backdropUrl && (
        <div className="hero-under-header relative h-48 w-full sm:h-64">
          <Image
            src={show.backdropUrl}
            alt=""
            fill
            sizes="100vw"
            className="object-cover object-top opacity-40"
            priority
          />
          <div className="absolute inset-0 bg-gradient-to-t from-background to-transparent" />
        </div>
      )}

      <div className="container mx-auto max-w-3xl px-4 pb-16">
        <div className={show.backdropUrl ? "relative -mt-7" : "pt-8"}>
          <div className="flex gap-4">
            {show.posterUrl && (
              <PosterLightbox url={show.posterUrl} largeUrl={tmdbImageUrl(show.posterPath, "w780")} alt={show.title} />
            )}
            {/* The title column takes the width up to Share, so the Watched by
                stack sits at its right edge whatever the title's length. */}
            <div className="min-w-0 flex-1">
              <CopyHold
                as="h1"
                label={show.title}
                items={[
                  { label: "Copy title", copy: show.title },
                  ...(show.year ? [{ label: "Copy title and year", copy: `${show.title} (${show.year})` }] : []),
                  { label: "Search", href: `/search?q=${encodeURIComponent(show.title)}` },
                ]}
                className="text-2xl font-bold leading-tight tracking-tight sm:text-3xl"
              >
                {show.title}
              </CopyHold>
              {/* The year, and on the same line, right-aligned, who you
                  follow on tvlog watched it (the avatar stack; its 44px tap
                  area hangs over the line without growing it). */}
              {yearLine && (
                <p className="mt-1 text-gray-400" data-year-line>
                  {yearLine}
                </p>
              )}
              {/* Beside the poster, under the year: the watchlist control
                  and the heart on one line. */}
              {state.signedIn && (
                <div className="mt-3 space-y-3" data-show-controls>
                  {watchlistRow && state.listState && (
                    <WatchlistButton
                      tmdbId={show.tmdbId}
                      title={show.title}
                      initialState={state.listState}
                      extra={addToList}
                    />
                  )}
                  <div className="flex items-center gap-5">
                    {heartAndRating}
                    {!watchlistRow && addToList}
                    {/* Trial: who you follow watched it, at the row's right
                        end; nothing (and no space) without anyone. */}
                    {WATCHED_BY_ENABLED && (
                      <div className="-my-2.5 ml-auto flex">
                        <Suspense fallback={null}>
                          <WatchedBy tmdbId={show.tmdbId} what={show.title} />
                        </Suspense>
                      </div>
                    )}
                  </div>
                </div>
              )}

            </div>
            {/* Level with the title's first line, at the column's right
                edge; the 44px tap target is pulled back in. */}
            <ShareButton
              title={show.title}
              path={showHref(show.tmdbId)}
              className="-mx-[11px] -mb-[11px] -mt-[7px] ml-auto shrink-0 self-start p-[11px]"
            />
          </div>

          {/* Filtered to a person, the episodes are the point: the overview
              is left out so they start above the fold. */}
          {show.overview && !personGroups && (
            <CopyHold
              label={`${show.title}, synopsis`}
              items={[{ label: "Copy synopsis", copy: show.overview }]}
              className="mt-4 text-sm leading-relaxed text-gray-300"
            >
              {show.overview}
            </CopyHold>
          )}
          {/* Reference links, quiet, at the end of the synopsis: for judging
              a show before starting it. Left out with a person filter, like
              the synopsis. */}
          {!personGroups && (
            <ShowReferenceLinks
              wikidataId={show.wikidataId}
              mayLookUp={state.signedIn}
            />
          )}
        </div>

        {personFilter && personGroups && (
          <PersonEpisodes
            show={show}
            filter={personFilter}
            groups={personGroups}
            watched={state.watched}
            signedIn={state.signedIn}
            today={todayIso()}
            diary={diary}
          />
        )}

        {/* One season unfurled: cast & crew sit above its episodes, as on a
            season page. Otherwise they follow the season list. */}
        {unfurled && people}

        {!personGroups && onlySeason && inlineEpisodes && (
          <section className="mt-8">
            <h2 className={showSectionHeading}>
              <Link href={seasonHref(show.tmdbId, onlySeason.seasonNumber)}>
                Episodes
              </Link>
            </h2>
            <EpisodeList
              tmdbId={show.tmdbId}
              title={show.title}
              year={show.year}
              seasonNumber={onlySeason.seasonNumber}
              episodes={episodeRows(inlineEpisodes)}
              favoriteEpisodes={favoriteEpisodes(state.favorites, onlySeason.seasonNumber)}
              {...rowFallbackArt(show)}
              watched={state.watched}
              seasonEpisodeCounts={seasonEpisodeCounts(show.seasons)}
              signedIn={state.signedIn}
              today={todayIso()}
              firstWatched={firstWatched}
            />
          </section>
        )}

        {!personGroups && (listedSeasons.length > 0 || !onlySeason) && (
          <section className="mt-8">
            <h2 className={showSectionHeading}>
              {onlySeason && inlineEpisodes ? "More" : "Seasons"}
            </h2>
            {listedSeasons.length === 0 ? (
              <p className="text-sm text-gray-500">No seasons listed.</p>
            ) : (
              <SeasonList
                tmdbId={show.tmdbId}
                seasons={listedSeasons}
                watched={state.watched}
                aired={airedEpisodeCounts(show, todayIso())}
              />
            )}
          </section>
        )}

        {!unfurled && people}

        {/* Notes: Friends | You. Streams in after the page (the first read
            builds the diary index; friends' notes have a hard time budget). */}
        <Suspense fallback={null}>
          <NotesHere tmdbId={show.tmdbId} diary={diary} />
        </Suspense>
      </div>
    </Page>
  );
}
