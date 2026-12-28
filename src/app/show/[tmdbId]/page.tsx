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
import SeasonsSection from "@/components/SeasonsSection";
import { seasonsHeading } from "@/lib/seasonCounts";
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
import { airedEpisodeCounts, airedSeasonNumbers, airedWatchedPercent } from "@/lib/showLog";
import { EyeIcon } from "@/components/ui/icons/EyeIcon";
import { WatchedEye } from "@/components/WatchedMarkers";
import { pickShowLogo, pickTextlessPoster, type ShowLogo, type TextlessPoster } from "@/lib/showLogo";
import ShowTitleLogo from "@/components/ShowTitleLogo";
import { ratingFor } from "@/lib/ratingState";
import ClampedText from "@/components/ClampedText";
import { showTagline } from "@/lib/showTagline";
import ShowActions from "@/components/ShowActions";
import { pickShowBackdrop } from "@/lib/showBackdrop";
import { SHOW_HERO_BOX, SHOW_HERO_POSTER_BOX, SHOW_HERO_PULL, SHOW_HERO_TEXT_DROP } from "@/components/showHero";

export const dynamic = "force-dynamic";

const showSectionHeading = `mb-2 ${sectionHeading}`;

/**
 * The header's layout (all kept so any can ship):
 * - "hero" (the default): the backdrop tall (40% of the screen,
 *   src/components/showHero.ts) and bright (a touch toned down), up under
 *   the status bar in the installed app, fading into the page over its
 *   lower part; another of the show's backdrops when TMDB's default is the
 *   poster's art again (src/lib/showBackdrop.ts). A round glass "..." in
 *   the header row at the right (src/components/ShowActions.tsx: Watchlist,
 *   Add to list, Share, in a sheet); under the picture the title block at
 *   the left (the text title, the year line, then the heart, Log and
 *   Watched by on one row) and a larger poster at the right, over the
 *   fade's lower part: the show's usual poster, as everywhere else (tap to
 *   enlarge). A show without a backdrop: the same, under the plain header.
 *   The logo title and textless poster stay behind HEADER_CHOICE.
 * - "poster" (the header before "hero"): see below.
 * - "backdrop": a show with a backdrop drops its poster from the header (it
 *   is usually the same artwork, title and all): a taller, brighter
 *   backdrop, the title large over its lower edge, the year · genres line
 *   and the controls full width under it. A show without a backdrop gets
 *   the "poster" header.
 * - "poster": the poster at the left with the title, year line and controls
 *   beside it (tap to enlarge), under a dim backdrop.
 */
/**
 * The tagline's look (above the synopsis), set apart from the synopsis
 * under it: small all-caps monospace, letter-spaced, grey (the system mono
 * stack, Tailwind's font-mono, as Settings' space ids). `gap` is the
 * synopsis's top margin after it.
 */
const TAGLINE_STYLE = {
  line: "font-mono text-xs uppercase leading-5 tracking-widest text-gray-400",
  gap: "mt-2.5",
} as const;

type ShowHeaderLayout = "hero" | "backdrop" | "poster";

/**
 * The logo header: the title as the show's own title art (its TMDB logo,
 * src/lib/showLogo.ts, one that reads on the dark page) beside a textless
 * poster (the show's best language-less poster, from the same cached images
 * entry), so the title art isn't shown twice. Both or neither: without one
 * of them, the usual poster and text title. The h1 stays (the logo is its
 * image, alt = the title) and keeps its hold menu; the lightbox opens the
 * poster that was tapped (the textless one). Off for now (a prototype); the
 * episode page uses the logo for the show's name regardless.
 */
const SHOW_LOGO_HEADER = false;
// The logo's box: at most this tall, at most the title row's width (a wide
// logo is shorter, a tall one capped here). Height is reserved from its
// aspect ratio, so nothing moves when it loads.
const TITLE_LOGO_MAX_HEIGHT = { poster: 60, backdrop: 64, hero: 64 } as const;
const SHOW_HEADER_LAYOUT: ShowHeaderLayout = "hero";

/**
 * The header as rendered: the layout, and for "hero":
 * - logo: the title as the show's logo when usable (off: Sim preferred the
 *   text title after trying it); logoHeight, its height cap;
 * - textless: the textless poster beside the logo (off: the usual poster);
 * - dim: how far the backdrop is toned down (HERO_DIM);
 * - backdrop: "pick" for src/lib/showBackdrop.ts (another backdrop when
 *   TMDB's default is the poster's art again), "default" for TMDB's.
 * The constants above, here so a preview build can swap them per request.
 */
type HeaderChoice = {
  layout: ShowHeaderLayout;
  logo: boolean;
  logoHeight: number;
  textless: boolean;
  dim: keyof typeof HERO_DIM;
  backdrop: "pick" | "default";
};
/** The hero backdrop's tone: 0 as TMDB has it, 1 a touch down, 2 a bit more. */
const HERO_DIM = { 0: "", 1: "opacity-[.86]", 2: "opacity-75" } as const;
const HEADER_CHOICE: HeaderChoice = {
  layout: SHOW_HEADER_LAYOUT,
  logo: false,
  logoHeight: TITLE_LOGO_MAX_HEIGHT.hero,
  textless: false,
  dim: 1,
  backdrop: "pick",
};

type HeaderArt = { logo: ShowLogo | null; poster: TextlessPoster | null };
const NO_ART: HeaderArt = { logo: null, poster: null };

/**
 * The hero header's art: the logo whenever there is a usable one; the
 * textless poster only if `choice.textless` (off), and only beside the logo.
 */
async function heroArt(
  show: { tmdbId: number; originalLanguage: string | null },
  choice: HeaderChoice,
): Promise<HeaderArt> {
  if (!choice.logo) return NO_ART;
  const [logo, poster] = await Promise.all([
    pickShowLogo(show),
    choice.textless ? pickTextlessPoster(show) : Promise.resolve(null),
  ]);
  return { logo, poster: logo ? poster : null };
}

// Genres on the year line ("2023 · Crime · Drama"): at most this many. The
// line wraps when they don't fit.
const YEAR_LINE_GENRES = 3;

/**
 * The year line's text: year · genres · status. It may wrap, but each dot
 * stays at the end of the part before it ("2005 · Animation ·" /
 * "Action & Adventure ·"), and the status holds to the last part (the eye
 * is never alone on a line).
 */
function YearLine({
  year,
  genres,
  progress,
}: {
  year: string | null;
  genres: string[];
  progress: ShowProgress | null;
}) {
  const parts = [year, ...genres.slice(0, YEAR_LINE_GENRES)].filter((p): p is string => Boolean(p));
  if (parts.length === 0 && !progress) return null;
  const last = parts.length - 1;
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          <span className="whitespace-nowrap">
            {part}
            {i < last && " ·"}
            {i === last && progress && (
              <>
                {" · "}
                <ProgressMark progress={progress} />
              </>
            )}
          </span>
          {i < last && " "}
        </span>
      ))}
      {parts.length === 0 && progress && <ProgressMark progress={progress} />}
    </>
  );
}

/** The logo header's two images, or null unless the show has both. */
async function logoHeader(show: {
  tmdbId: number;
  originalLanguage: string | null;
}): Promise<{ logo: ShowLogo; poster: TextlessPoster } | null> {
  const [logo, poster] = await Promise.all([pickShowLogo(show), pickTextlessPoster(show)]);
  return logo && poster ? { logo, poster } : null;
}

type ShowProgress = { kind: "watched" } | { kind: "watching"; percent: number | null };

/** The year line's status: an eye, with the percentage while watching. */
function ProgressMark({ progress }: { progress: ShowProgress }) {
  if (progress.kind === "watched") {
    return (
      <span className="inline-flex align-[-2px]">
        <WatchedEye className="h-[18px] w-[18px]" />
      </span>
    );
  }
  const { percent } = progress;
  return (
    <span
      role="img"
      aria-label={percent === null ? "Watching" : `Watching, ${percent}% watched`}
      className="inline-flex items-center gap-1 align-[-2px]"
    >
      <EyeIcon className="h-[18px] w-[18px]" />
      {percent !== null && <span className="tabular-nums">{percent}%</span>}
    </span>
  );
}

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

  const choice = HEADER_CHOICE;
  // "backdrop" needs a backdrop; without one it is the "poster" header.
  const layout: ShowHeaderLayout =
    choice.layout === "backdrop" && !show.backdropUrl ? "poster" : choice.layout;

  // The account state, the cast and (for a one-season show) the episodes are
  // independent; none of them may take the page down.
  const [state, credits, inlineEpisodes, personFilter, rating, artHeader, heroBackdropPath] = await Promise.all([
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
    layout === "hero"
      ? heroArt(show, choice)
      : SHOW_LOGO_HEADER
        ? logoHeader(show).then((a): HeaderArt => a ?? NO_ART)
        : Promise.resolve(NO_ART),
    layout === "hero" && choice.backdrop === "pick" ? pickShowBackdrop(show) : Promise.resolve(show.backdropPath),
  ]);
  // The hero's picture, at the size show.backdropUrl uses.
  const heroBackdropUrl = tmdbImageUrl(heroBackdropPath, "original") ?? show.backdropUrl;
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
  // Trial: who you follow watched it, at the controls' right end; nothing
  // (and no space) without anyone.
  const watchedBy = WATCHED_BY_ENABLED && (
    <div className="-my-2.5 ml-auto flex">
      <Suspense fallback={null}>
        <WatchedBy tmdbId={show.tmdbId} what={show.title} />
      </Suspense>
    </div>
  );
  const showTitle = (className: string, maxHeight: number) => (
    <CopyHold
      as="h1"
      label={show.title}
      items={[
        { label: "Copy title", copy: show.title },
        ...(show.year ? [{ label: "Copy title and year", copy: `${show.title} (${show.year})` }] : []),
        { label: "Search", href: `/search?q=${encodeURIComponent(show.title)}` },
      ]}
      className={className}
    >
      {artHeader.logo ? (
        <ShowTitleLogo logo={artHeader.logo} alt={show.title} maxHeight={maxHeight} priority />
      ) : (
        show.title
      )}
    </CopyHold>
  );
  // Level with the title's first line, at the column's right edge; the 44px
  // tap target is pulled back in.
  const share = (
    <ShareButton
      title={show.title}
      path={showHref(show.tmdbId)}
      className="-mx-[11px] -mb-[11px] -mt-[7px] ml-auto shrink-0 self-start p-[11px]"
    />
  );
  // The show's status, quiet, at the end of the year line: Watching is an
  // eye and how much of the aired regular episodes you've logged ("43%",
  // specials never counted: airedWatchedPercent); Watched (the shelf, or
  // every aired regular episode logged: `done`) is the eye alone, in the
  // green of WatchedEye (src/components/WatchedMarkers.tsx). Neither: nothing.
  const progress: ShowProgress | null =
    listState === "watched"
      ? { kind: "watched" }
      : listState === "watching"
        ? { kind: "watching", percent: airedWatchedPercent(show, state.watched, todayIso()) }
        : null;
  const tagline = showTagline(show.tagline, show.title, show.overview);
  // The year and TMDB's genres (from the show detail already fetched: no
  // extra request), then the status: "2023 · Crime · Drama · [eye] 43%".
  const yearLine = (
    <YearLine
      year={show.year}
      genres={show.genres.map((g) => g.name)}
      progress={progress}
    />
  );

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
      {layout === "hero" && (
        // The "..." in the header row, at the right (phones; from `sm` up,
        // over the backdrop's top right): above the header (z-40), which
        // is transparent over the picture.
        <div className="container relative z-50 mx-auto h-0 max-w-3xl px-4">
          <div className="pointer-events-none absolute bottom-0 right-4 flex h-14 items-center sm:bottom-auto sm:top-3 sm:h-auto">
            <ShowActions
              tmdbId={show.tmdbId}
              title={show.title}
              year={show.year}
              path={showHref(show.tmdbId)}
              watchlist={state.signedIn && watchlistRow ? state.listState : null}
              lists={state.signedIn}
            />
          </div>
        </div>
      )}
      {show.backdropUrl &&
        (layout === "hero" ? (
          <div className={SHOW_HERO_BOX} data-show-hero>
            <Image
              src={heroBackdropUrl ?? show.backdropUrl}
              alt=""
              fill
              sizes="100vw"
              className={`object-cover object-center ${HERO_DIM[choice.dim]}`}
              priority
            />
            <div className="show-hero-top absolute inset-x-0 top-0" />
            <div className="show-hero-fade absolute inset-0" />
          </div>
        ) : layout === "backdrop" ? (
          <div className="hero-under-header relative h-64 w-full sm:h-80">
            <Image
              src={show.backdropUrl}
              alt=""
              fill
              sizes="100vw"
              className="object-cover object-top opacity-80"
              priority
            />
            {/* Dark under the title, which sits over the image's lower edge. */}
            <div className="absolute inset-0 bg-gradient-to-t from-background via-background/40 to-transparent" />
          </div>
        ) : (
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
        ))}

      <div className="container mx-auto max-w-3xl px-4 pb-16">
        <div
          className={
            layout === "hero"
              ? show.backdropUrl
                ? `relative ${SHOW_HERO_PULL}`
                : "pt-4"
              : show.backdropUrl
                ? layout === "backdrop"
                  ? "relative -mt-16"
                  : "relative -mt-7"
                : "pt-8"
          }
        >
          {layout === "hero" ? (
            // The title block at the left, the poster at the right; the
            // block starts lower, where the fade is near the page colour.
            <div className="flex items-start gap-4">
              <div className={`min-w-0 flex-1 ${show.backdropUrl ? SHOW_HERO_TEXT_DROP : ""}`}>
                {showTitle("text-[26px] font-bold leading-tight tracking-tight [overflow-wrap:anywhere] sm:text-4xl", choice.logoHeight)}
                <p className="mt-1.5 text-gray-400 empty:hidden" data-year-line>
                  {yearLine}
                </p>
                {/* The heart and Log (the actions you take here most),
                    then who you follow watched it, at the row's end. */}
                {state.signedIn && (
                  <div className="mt-4 flex items-center gap-5" data-show-controls>
                    {heartAndRating}
                    {watchedBy}
                  </div>
                )}
              </div>
              {show.posterUrl && (
                <PosterLightbox
                  url={artHeader.poster?.url ?? show.posterUrl}
                  largeUrl={artHeader.poster?.largeUrl ?? tmdbImageUrl(show.posterPath, "w780")}
                  alt={show.title}
                  box={SHOW_HERO_POSTER_BOX}
                  sizes="160px"
                />
              )}
            </div>
          ) : layout === "backdrop" ? (
            <>
              <div className="flex gap-3">
                {showTitle("min-w-0 flex-1 text-3xl font-bold leading-tight tracking-tight sm:text-4xl", TITLE_LOGO_MAX_HEIGHT.backdrop)}
                {share}
              </div>
              <p className="mt-1 text-gray-400 empty:hidden" data-year-line>
                {yearLine}
              </p>
              {/* The controls, full width: they wrap onto a second line only
                  when they don't fit. */}
              {state.signedIn && (
                <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-3" data-show-controls>
                  {watchlistRow && state.listState && (
                    <WatchlistButton
                      tmdbId={show.tmdbId}
                      title={show.title}
                      initialState={state.listState}
                      extra={addToList}
                    />
                  )}
                  {heartAndRating}
                  {!watchlistRow && addToList}
                  {watchedBy}
                </div>
              )}
            </>
          ) : (
          <div className="flex gap-4">
            {show.posterUrl && (
              <PosterLightbox
                url={artHeader.poster?.url ?? show.posterUrl}
                largeUrl={artHeader.poster?.largeUrl ?? tmdbImageUrl(show.posterPath, "w780")}
                alt={show.title}
              />
            )}
            {/* The column runs to the page's right inset; only the title's
                row makes room for Share, so the year line and the Watched by
                stack use the full width. */}
            <div className="min-w-0 flex-1">
              <div className="flex gap-3">
                {showTitle("min-w-0 flex-1 text-2xl font-bold leading-tight tracking-tight sm:text-3xl", TITLE_LOGO_MAX_HEIGHT.poster)}
                {share}
              </div>
              {/* The year, and on the same line, right-aligned, who you
                  follow on tvlog watched it (the avatar stack; its 44px tap
                  area hangs over the line without growing it). */}
              <p className="mt-1 text-gray-400 empty:hidden" data-year-line>
                {yearLine}
              </p>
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
                    {watchedBy}
                  </div>
                </div>
              )}

            </div>
          </div>
          )}

          {/* Filtered to a person, the episodes are the point: the overview
              is left out so they start above the fold. */}
          {/* The tagline, a quieter line just above the synopsis (not in
              its clamp); left out when it only repeats the title or the
              synopsis's first sentence, and with a person filter. */}
          {tagline && !personGroups && (
            <CopyHold
              label={`${show.title}, tagline`}
              items={[{ label: "Copy tagline", copy: tagline }]}
              className={`mt-4 ${TAGLINE_STYLE.line}`}
            >
              {tagline}
            </CopyHold>
          )}
          {show.overview && !personGroups && (
            // Reading text, clamped to four lines like the season and episode
            // synopses (more / less, or a tap on the text); hold to copy.
            <ClampedText
              text={show.overview}
              className={tagline ? TAGLINE_STYLE.gap : "mt-4"}
              hold={{ label: `${show.title}, synopsis`, items: [{ label: "Copy synopsis", copy: show.overview }] }}
            />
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

        {!personGroups && (listedSeasons.length > 0 || !onlySeason) &&
          (listedSeasons.length === 0 ? (
            <section className="mt-8">
              <h2 className={showSectionHeading}>Seasons</h2>
              <p className="text-sm text-gray-500">No seasons listed.</p>
            </section>
          ) : (
            <SeasonsSection
              heading={onlySeason && inlineEpisodes ? "More" : seasonsHeading(realSeasons.length)}
              tmdbId={show.tmdbId}
              seasons={listedSeasons}
              // The row's posters at its size; a season without one shows the
              // show's poster, as its own page does.
              rowPosters={Object.fromEntries(
                listedSeasons.map((s) => [s.seasonNumber, tmdbImageUrl(s.posterPath, "w342") ?? show.posterUrl]),
              )}
              watched={state.watched}
              aired={airedEpisodeCounts(show, todayIso())}
            />
          ))}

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
