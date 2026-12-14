import type { ReactNode } from "react";
import Image from "next/image";

// Artwork boxes. No "use client": server and client components render them.

/** The card poster box: full card width, 2:3, rounded, on the placeholder grey. */
const POSTER_BOX = "relative aspect-[2/3] w-full overflow-hidden rounded-md bg-raised";
/** The search / watchlist grids' box (a lighter placeholder). */
export const GRID_POSTER_BOX = "relative aspect-[2/3] w-full overflow-hidden rounded-md bg-gray-800";
/** A row's small 40px poster (season lists, history rollups). */
export const THUMB_POSTER_BOX = "relative aspect-[2/3] w-10 shrink-0 overflow-hidden rounded bg-raised";
/** The page header's poster (show, season, movie pages). */
export const HEADER_POSTER_BOX =
  "relative aspect-[2/3] w-24 shrink-0 overflow-hidden rounded-md bg-gray-800 sm:w-32";

/** "No poster", centred in the box. */
function NoPoster() {
  return (
    <span className="flex h-full items-center justify-center p-2 text-center text-xs text-gray-500">
      No poster
    </span>
  );
}

/**
 * A 2:3 artwork box with a Next <Image> filling it, or `fallback` when there
 * is no image ("No poster" unless given; `null` for an empty box). The image
 * is decorative (alt "") unless `alt` is given: rows put the title as text in
 * the same link, which names it. `priority` for artwork in the first
 * screenful; the rest loads lazily.
 */
export function Poster({
  url,
  sizes = "96px",
  priority = false,
  alt = "",
  box = POSTER_BOX,
  imageClassName = "object-cover",
  fallback = <NoPoster />,
  draggable,
}: {
  url: string | null | undefined;
  sizes?: string;
  priority?: boolean;
  alt?: string;
  /** The box's classes (size, radius, placeholder colour). */
  box?: string;
  imageClassName?: string;
  fallback?: ReactNode;
  /** false: the image can't be dragged out (Discover's press and hold). */
  draggable?: boolean;
}) {
  return (
    <div className={box}>
      {url ? (
        <Image
          src={url}
          alt={alt}
          fill
          sizes={sizes}
          {...(priority ? { priority: true } : { loading: "lazy" as const })}
          className={imageClassName}
          draggable={draggable}
        />
      ) : (
        fallback
      )}
    </div>
  );
}
