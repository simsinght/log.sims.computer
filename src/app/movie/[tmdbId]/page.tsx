import Image from "next/image";
import { notFound } from "next/navigation";
import {
  getMovieDetail,
  isConfigured,
  isSlowDown,
  type MovieDetail,
} from "@/lib/tmdb";
import SlowDown from "@/components/SlowDown";
import { parseRouteInt } from "@/lib/routes";
import { formatRuntime } from "@/lib/format";
import { requireAgent } from "@/lib/requireAuth";
import PeopleRow from "@/components/PeopleRow";
import LetterboxdLink from "@/components/LetterboxdLink";
import { Page } from "@/components/ui/Page";

export const dynamic = "force-dynamic";

/**
 * A read-only movie page, reached from a person's Movies row so a movie can be
 * looked at without leaving the app. Laid out like the show page minus
 * seasons and every account control: tvlog logs TV, so there is no logging,
 * watchlist or any other write for movies. One TMDB call (detail + credits).
 */
export default async function MoviePage({
  params,
}: {
  params: Promise<{ tmdbId: string }>;
}) {
  await requireAgent();
  const { tmdbId: raw } = await params;
  const tmdbId = parseRouteInt(raw, 1);
  if (tmdbId === null || !isConfigured()) notFound();

  let movie: MovieDetail;
  try {
    movie = await getMovieDetail(tmdbId);
  } catch (err) {
    // A guest out of TMDB lookups for the minute: a calm page, not a 404.
    if (isSlowDown(err)) return <SlowDown />;
    notFound();
  }

  const meta = [movie.year, formatRuntime(movie.runtime)]
    .filter(Boolean)
    .join(" · ");

  return (
    <Page>
      {movie.backdropUrl && (
        <div className="hero-under-header relative h-48 w-full sm:h-64">
          <Image
            src={movie.backdropUrl}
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
        <div className={movie.backdropUrl ? "relative -mt-7" : "pt-8"}>
          <div className="flex gap-4">
            {movie.posterUrl && (
              <div className="relative aspect-[2/3] w-24 shrink-0 overflow-hidden rounded-md bg-gray-800 sm:w-32">
                <Image
                  src={movie.posterUrl}
                  alt={movie.title}
                  fill
                  sizes="128px"
                  className="object-cover"
                />
              </div>
            )}
            <div className="min-w-0">
              <h1 className="text-2xl font-bold leading-tight tracking-tight sm:text-3xl">
                {movie.title}
              </h1>
              {meta && <p className="mt-1 text-gray-400">{meta}</p>}
              {movie.genres.length > 0 && (
                <p className="mt-1 text-sm text-gray-500">
                  {movie.genres.join(", ")}
                </p>
              )}
              <LetterboxdLink tmdbId={tmdbId} />
            </div>
          </div>

          {movie.overview && (
            <p className="mt-4 text-sm leading-relaxed text-gray-300">
              {movie.overview}
            </p>
          )}
        </div>

        <PeopleRow
          idPrefix="movie-people"
          groups={[
            { id: "cast", label: "Cast", people: movie.cast },
            { id: "crew", label: "Crew", people: movie.crew },
          ]}
        />
      </div>
    </Page>
  );
}
