import Image from "next/image";
import Link from "next/link";
import WatchedAgo from "@/components/WatchedAgo";
import type { RecentSeason } from "@/lib/recentWatches";
import type { WatchlistShow } from "@/lib/atproto/records";
import { byNewest, type Favorite } from "@/lib/favorites";
import { seasonHref, showHref } from "@/lib/routes";
import { favoriteLink } from "@/components/favoriteItem";

export const sectionHeading =
  "text-sm font-semibold uppercase tracking-wide text-gray-500";

// The horizontal scroller PeopleRow uses: bleeds out of the page's 16px side
// padding and puts it back as padding + scroll padding, so the first card
// lines up with the heading and the last can scroll clear of the edge.
export const rowClass =
  "no-scrollbar -mx-4 flex snap-x snap-proximity scroll-pl-4 gap-3 overflow-x-auto overscroll-x-contain pl-4";

// With the 12px gap, restores the 16px right inset at the end of a row (end
// padding on a scroller is unreliable in Safari).
export function RowEnd() {
  return <li aria-hidden className="w-1 shrink-0" />;
}

export const WATCHLIST_CARD_WIDTH = "w-24";

/**
 * The 2:3 poster tile the poster rows share ("No poster" when missing). The
 * image is decorative (alt ""): every row puts the title as text in the same
 * link, which names it. `priority` for posters in the first screenful.
 */
export function Poster({
  url,
  sizes = "96px",
  priority = false,
}: {
  url: string | null;
  sizes?: string;
  priority?: boolean;
}) {
  return (
    <div className="relative aspect-[2/3] w-full overflow-hidden rounded-md bg-[#1c1c1c]">
      {url ? (
        <Image
          src={url}
          alt=""
          fill
          sizes={sizes}
          {...(priority ? { priority: true } : { loading: "lazy" as const })}
          className="object-cover"
        />
      ) : (
        <span className="flex h-full items-center justify-center p-2 text-center text-xs text-gray-500">
          No poster
        </span>
      )}
    </div>
  );
}

function seasonLabel(season: number): string {
  return season === 0 ? "Specials" : `Season ${season}`;
}

export function RecentRow({ seasons }: { seasons: RecentSeason[] }) {
  if (seasons.length === 0) {
    return <p className="text-sm text-gray-500">Nothing watched yet.</p>;
  }
  return (
    <ul className={rowClass}>
      {seasons.map((s) => {
        const label = seasonLabel(s.season);
        return (
          <li
            key={`${s.tmdbId}:${s.season}`}
            className={`${WATCHLIST_CARD_WIDTH} shrink-0 snap-start`}
          >
            <Link
              href={seasonHref(s.tmdbId, s.season)}
              prefetch={false}
              aria-label={`${s.title} ${label}`}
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
          </li>
        );
      })}
      <RowEnd />
    </ul>
  );
}

export function WatchlistRow({ shows }: { shows: WatchlistShow[] }) {
  if (shows.length === 0) {
    return (
      <p className="text-sm text-gray-500">Nothing on your watchlist yet.</p>
    );
  }
  return (
    <ul className={rowClass}>
      {shows.map((show) => (
        <li
          key={show.tmdbId}
          className={`${WATCHLIST_CARD_WIDTH} shrink-0 snap-start`}
        >
          <Link href={showHref(show.tmdbId)} prefetch={false} className="block">
            <Poster url={show.posterUrl} />
            <p className="mt-2 line-clamp-2 h-10 text-sm leading-5">
              {show.title}
            </p>
          </Link>
        </li>
      ))}
      <RowEnd />
    </ul>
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
 * Recently watched: newest first, at most FAVORITES_ROW_LIMIT, then "See
 * all" (`seeAllHref`). Nothing at all when there are none.
 */
export function FavoritesSection({ favorites, seeAllHref }: { favorites: Favorite[]; seeAllHref: string }) {
  if (favorites.length === 0) return null;
  const shown = [...favorites].sort(byNewest).slice(0, FAVORITES_ROW_LIMIT);
  return (
    <section aria-labelledby="favorites-heading" className="mt-8">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="favorites-heading" className={sectionHeading}>
          Favorites
        </h2>
        {favorites.length > shown.length && <SeeAll href={seeAllHref} />}
      </div>
      <ul className={rowClass}>
        {shown.map((f) => (
          <li key={f.rkey} className={`${WATCHLIST_CARD_WIDTH} shrink-0 snap-start`}>
            <FavoriteCard favorite={f} />
          </li>
        ))}
        <RowEnd />
      </ul>
    </section>
  );
}

/** Every favorite as a grid (the "See all" page). */
export function FavoritesGrid({ favorites }: { favorites: Favorite[] }) {
  return (
    <ul className="grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-5">
      {[...favorites].sort(byNewest).map((f) => (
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
          <div className="aspect-[2/3] w-full rounded-md bg-[#1c1c1c]" />
          {kind === "recent" ? (
            // Same height as a season card's three text lines (20 + 16 + 16).
            <div className="mt-2 flex h-[3.25rem] flex-col justify-center gap-1.5">
              <div className="h-3.5 w-4/5 rounded bg-[#1c1c1c]" />
              <div className="h-3 w-1/2 rounded bg-[#1c1c1c]" />
              <div className="h-3 w-1/3 rounded bg-[#1c1c1c]" />
            </div>
          ) : (
            <>
              <div className="mt-2 h-3.5 w-4/5 rounded bg-[#1c1c1c]" />
              <div className="mt-1.5 h-3 w-1/2 rounded bg-[#1c1c1c]" />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
