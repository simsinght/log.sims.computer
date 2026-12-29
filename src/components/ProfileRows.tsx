import type { ReactNode } from "react";
import Link from "next/link";
import WatchedAgo from "@/components/WatchedAgo";
import type { RecentSeason } from "@/lib/recentWatches";
import type { WatchlistShow } from "@/lib/atproto/records";
import { favoriteKind, favoriteRowKind, type Favorite } from "@/lib/favorites";
import { seasonHref, showHref } from "@/lib/routes";
import { favoriteLink } from "@/lib/favoriteLink";
import { sectionHeading } from "@/components/ui/headings";
import { Poster } from "@/components/ui/Poster";

// The horizontal scroller PeopleRow uses: bleeds out of the page's 16px side
// padding and puts it back as padding + scroll padding, so the first card
// lines up with the heading and the last can scroll clear of the edge.
const rowClass =
  "no-scrollbar -mx-4 flex snap-x snap-proximity scroll-pl-4 gap-3 overflow-x-auto overscroll-x-contain pl-4";

// With the 12px gap, restores the 16px right inset at the end of a row (end
// padding on a scroller is unreliable in Safari).
function RowEnd() {
  return <li aria-hidden className="w-1 shrink-0" />;
}

const WATCHLIST_CARD_WIDTH = "w-24";

/**
 * A horizontal row of 96px cards (the profile's Recently watched, Watchlist,
 * Favorites and Lists rows, a person's credits): `rowClass` plus the end
 * spacer. With `label`, the row is focusable (arrow keys scroll it) and
 * named by it.
 */
export function CardRow({ label, children }: { label?: string; children: ReactNode }) {
  if (label === undefined) {
    return (
      <ul className={rowClass}>
        {children}
        <RowEnd />
      </ul>
    );
  }
  return (
    <ul
      // Focusable so the row can be scrolled with the arrow keys.
      tabIndex={0}
      aria-label={label}
      className={`${rowClass} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40`}
    >
      {children}
      <RowEnd />
    </ul>
  );
}

/** One card in a CardRow. */
export function CardRowItem({ children }: { children: ReactNode }) {
  return <li className={`${WATCHLIST_CARD_WIDTH} shrink-0 snap-start`}>{children}</li>;
}

function seasonLabel(season: number): string {
  return season === 0 ? "Specials" : `Season ${season}`;
}

export function RecentRow({ seasons }: { seasons: RecentSeason[] }) {
  if (seasons.length === 0) {
    return <p className="text-sm text-gray-500">Nothing watched yet.</p>;
  }
  return (
    <CardRow>
      {seasons.map((s) => {
        // A whole-show card (a show-level log) names no season.
        const label = s.show ? "" : seasonLabel(s.season);
        return (
          <CardRowItem key={`${s.tmdbId}:${s.show ? "show" : s.season}`}>
            <Link
              href={s.show ? showHref(s.tmdbId) : seasonHref(s.tmdbId, s.season)}
              prefetch={false}
              aria-label={label ? `${s.title} ${label}` : s.title}
              className="block"
            >
              <Poster url={s.posterUrl} />
              <p className="mt-2 truncate text-sm leading-5" title={s.title}>
                {s.title}
              </p>
              {/* Season and time on their own lines: at 96px "Season 12 ·
                  Nov 12" would not fit on one. */}
              <p className="h-4 truncate text-xs leading-4 text-gray-400">
                {label}
              </p>
              <p className="h-4 truncate text-xs leading-4 text-gray-600">
                <WatchedAgo iso={s.watchedAt} precision={s.watchedAtPrecision} />
              </p>
            </Link>
          </CardRowItem>
        );
      })}
    </CardRow>
  );
}

export function WatchlistRow({ shows }: { shows: WatchlistShow[] }) {
  if (shows.length === 0) {
    return (
      <p className="text-sm text-gray-500">Nothing on your watchlist yet.</p>
    );
  }
  return (
    <CardRow>
      {shows.map((show) => (
        <CardRowItem key={show.tmdbId}>
          <Link href={showHref(show.tmdbId)} prefetch={false} className="block">
            <Poster url={show.posterUrl} />
            <p className="mt-2 line-clamp-2 h-10 text-sm leading-5">
              {show.title}
            </p>
          </Link>
        </CardRowItem>
      ))}
    </CardRow>
  );
}

/** A section heading's "See all" link (44px tall target, no layout height). */
export function SeeAll({ href }: { href: string }) {
  return (
    <Link
      href={href}
      prefetch={false}
      className="-my-3 flex min-h-11 items-center px-1 text-sm font-medium text-gray-300 transition-colors hover:text-white"
    >
      See all
    </Link>
  );
}

/** Favorites shown in a profile's row; past this, "See all" opens the grid. */
export const FAVORITES_ROW_LIMIT = 12;

/**
 * One favorite as a poster card (the Recently watched card's look): the
 * poster, the title, and for a season or episode a short caption ("S2",
 * "S2E5"). Shows keep the caption line empty so every card is one height.
 */
export function FavoriteCard({ favorite, sizes = "96px" }: { favorite: Favorite; sizes?: string }) {
  const { href, title, caption, label } = favoriteLink(favorite);
  return (
    <Link href={href} prefetch={false} aria-label={label} className="block">
      <Poster url={favorite.posterUrl} sizes={sizes} />
      <p className="mt-2 truncate text-sm leading-5" title={title}>
        {title}
      </p>
      <p className="h-4 truncate text-xs leading-4 text-gray-400">{caption}</p>
    </Link>
  );
}

/**
 * A profile's Favorites (own and other people's alike), directly under
 * Recently watched: one kind, the one the favorites page opens on (shows
 * when there are any, else seasons, else episodes; favoriteRowKind), in
 * the given order, at most FAVORITES_ROW_LIMIT, then "See all"
 * (`seeAllHref`: the favorites page, with every kind). Never an empty
 * section: nothing at all without a favorite to show. Your own (`own`):
 * "See all" always, so the page (and its Edit) is one tap away.
 */
export function FavoritesSection({
  favorites,
  seeAllHref,
  own = false,
}: {
  favorites: Favorite[];
  seeAllHref: string;
  own?: boolean;
}) {
  const kind = favoriteRowKind(favorites);
  const row = kind ? favorites.filter((f) => favoriteKind(f) === kind) : [];
  if (row.length === 0) return null;
  const shown = row.slice(0, FAVORITES_ROW_LIMIT);
  return (
    <section aria-labelledby="favorites-heading" className="mt-8">
      <div className={`flex items-center justify-between ${shown.length > 0 ? "mb-3" : ""}`}>
        <h2 id="favorites-heading" className={sectionHeading}>
          Favorites
        </h2>
        {(own || row.length > shown.length) && <SeeAll href={seeAllHref} />}
      </div>
      {shown.length > 0 && (
        <CardRow>
          {shown.map((f) => (
            <CardRowItem key={f.rkey}>
              <FavoriteCard favorite={f} />
            </CardRowItem>
          ))}
        </CardRow>
      )}
    </section>
  );
}

/** Favorites as a grid, in the order given (the favorites page's sections). */
export function FavoritesGrid({ favorites }: { favorites: Favorite[] }) {
  return (
    <ul className="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-5">
      {favorites.map((f) => (
        <li key={f.rkey}>
          <FavoriteCard favorite={f} sizes="(max-width: 640px) 33vw, 160px" />
        </li>
      ))}
    </ul>
  );
}

/** Placeholder row while a section streams in (also used by loading.tsx). */
export function RowSkeleton({ kind }: { kind: "recent" | "watchlist" }) {
  return (
    <ul aria-hidden className={`${rowClass} animate-pulse overflow-hidden`}>
      {Array.from({ length: 4 }).map((_, i) => (
        <li key={i} className={`${WATCHLIST_CARD_WIDTH} shrink-0`}>
          <div className="aspect-[2/3] w-full rounded-md bg-raised" />
          {kind === "recent" ? (
            // Same height as a season card's three text lines (20 + 16 + 16).
            <div className="mt-2 flex h-[3.25rem] flex-col justify-center gap-1.5">
              <div className="h-3.5 w-4/5 rounded bg-raised" />
              <div className="h-3 w-1/2 rounded bg-raised" />
              <div className="h-3 w-1/3 rounded bg-raised" />
            </div>
          ) : (
            <>
              <div className="mt-2 h-3.5 w-4/5 rounded bg-raised" />
              <div className="mt-1.5 h-3 w-1/2 rounded bg-raised" />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
