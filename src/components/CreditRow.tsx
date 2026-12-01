import Image from "next/image";
import Link from "next/link";
import type { PersonCredit } from "@/lib/tmdb";
import { movieHref, showWithPersonHref } from "@/lib/routes";
import {
  RowEnd,
  WATCHLIST_CARD_WIDTH,
  rowClass,
} from "@/components/ProfileRows";

// The dim bottom line: episodes for a show ("62 episodes"), else the year.
function meta(credit: PersonCredit): string {
  if (credit.episodeCount) {
    return `${credit.episodeCount} ${credit.episodeCount === 1 ? "episode" : "episodes"}`;
  }
  return credit.year ?? "";
}

/**
 * A person's shows or movies as a horizontally scrolling row of poster cards —
 * the profile page's Watchlist row, plus the role and an episodes/year line.
 * Shows link to the show page filtered to this person's episodes, movies to
 * the read-only movie page.
 */
export default function CreditRow({
  credits,
  label,
  personId,
}: {
  credits: PersonCredit[];
  label: string;
  // Whose page this is: a show card opens the show filtered to their episodes.
  personId: number;
}) {
  return (
    <ul
      // Focusable so the row can be scrolled with the arrow keys.
      tabIndex={0}
      aria-label={label}
      className={`${rowClass} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40`}
    >
      {credits.map((c) => (
        <li
          key={`${c.mediaType}-${c.tmdbId}`}
          className={`${WATCHLIST_CARD_WIDTH} shrink-0 snap-start`}
        >
          <Link
            href={
              c.mediaType === "tv"
                ? showWithPersonHref(c.tmdbId, personId)
                : movieHref(c.tmdbId)
            }
            prefetch={false}
            className="block"
          >
            <div className="relative aspect-[2/3] w-full overflow-hidden rounded-md bg-[#1c1c1c]">
              {c.posterUrl ? (
                <Image
                  src={c.posterUrl}
                  alt=""
                  fill
                  sizes="96px"
                  loading="lazy"
                  className="object-cover"
                />
              ) : (
                <span className="flex h-full items-center justify-center p-2 text-center text-xs text-gray-500">
                  No poster
                </span>
              )}
            </div>
            {/* Fixed-height text blocks keep every card the same height. */}
            <p className="mt-2 line-clamp-2 h-10 text-sm leading-5">
              {c.title}
            </p>
            <p className="line-clamp-2 h-8 text-xs leading-4 text-gray-400">
              {c.role}
            </p>
            <p className="h-4 truncate text-xs leading-4 text-gray-600">
              {meta(c)}
            </p>
          </Link>
        </li>
      ))}
      <RowEnd />
    </ul>
  );
}
