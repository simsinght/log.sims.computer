import Link from "next/link";
import type { PersonCredit } from "@/lib/tmdb";
import { movieHref, showWithPersonHref } from "@/lib/routes";
import {
  CardRow,
  CardRowItem,
} from "@/components/ProfileRows";
import { Poster } from "@/components/ui/Poster";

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
    <CardRow label={label}>
      {credits.map((c) => (
        <CardRowItem key={`${c.mediaType}-${c.tmdbId}`}>
          <Link
            href={
              c.mediaType === "tv"
                ? showWithPersonHref(c.tmdbId, personId)
                : movieHref(c.tmdbId)
            }
            prefetch={false}
            className="block"
          >
            <Poster url={c.posterUrl} />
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
        </CardRowItem>
      ))}
    </CardRow>
  );
}
