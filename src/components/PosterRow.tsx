import type { AnchorHTMLAttributes, ReactNode } from "react";
import Link from "next/link";
import { Poster } from "@/components/ui/Poster";
import EpisodeArt from "@/components/EpisodeArt";
import { sectionHeading } from "@/components/ui/headings";

/**
 * The home's compact poster rows (Discover, then Following and People you
 * know under it): a heading,
 * then one tight horizontal row of 2:3 posters, about 4.3 visible at a 402pt
 * phone width (or, shape="still", 16:9 episode stills for Following: 146 wide,
 * 82 tall, same gap, radius and heading). Sized so two of them (one with a two-line caption) fit in the
 * top half of an 874pt-tall screen, header included.
 *
 * Spacing, top to bottom: heading (20) + HEADING_GAP 8 + poster 123
 * (+ an optional caption) — then the next section starts SECTION_GAP below.
 */

// Poster width; height follows at 2:3 (82 → 123).
const POSTER_ROW_CARD_WIDTH = "w-[82px]";
const POSTER_ROW_IMAGE_SIZES = "82px";
// shape="still" (Following: items are episodes, plus round person tiles): a 16:9 episode still,
// 146 wide → 82 tall, about 2.6 visible at 402pt.
export const POSTER_ROW_STILL_WIDTH = "w-[146px]";
export const POSTER_ROW_STILL_SIZES = "146px";
// A portrait poster in a still row (/activity's season / show cards): the
// stills' 82px height at 2:3.
export const POSTER_ROW_STILL_POSTER_WIDTH = "w-[55px]";

type PosterRowShape = "poster" | "still";
// Between a section's heading and its row, and between home sections.
export const POSTER_ROW_HEADING_GAP = "mb-2";
export const POSTER_ROW_SECTION_GAP = "mt-5";

// The page's 16px gutter as the row's starting inset; it bleeds to the edges
// when scrolled (as rowClass in ProfileRows, with an 8px gap).
const posterRowClass =
  "no-scrollbar -mx-4 flex snap-x snap-proximity scroll-pl-4 gap-2 overflow-x-auto overscroll-x-contain pl-4";

export interface PosterRowItem {
  key: string | number;
  href: string;
  posterUrl: string | null;
  // The link's accessible name (the show's title); never drawn.
  label: string;
  // Optional lines under the poster (Discover has none). Kept short: the
  // Activity row's budget is two text-xs lines (32px).
  caption?: ReactNode;
  // A line between the art and the caption that is its own link (the
  // Activity row's author, to their profile). With one, the art and the
  // caption are two links to `href` (the caption's hidden from assistive
  // tech and the tab order: the art's link already names the item).
  byline?: ReactNode;
  // shape="still" only: the episode still, then the show's backdrop, then
  // posterUrl shown whole (EpisodeArt's fallbacks).
  stillUrl?: string | null;
  backdropUrl?: string | null;
  // Drawn instead of the art: a suggested person's round avatar tile.
  art?: ReactNode;
  // The item's width class instead of the shape's (a narrow person tile in a still row).
  width?: string;
  // Called when the item's link is followed (a person tile: pressed).
  onOpen?: () => void;
  // Drawn over the item, outside its link (a person tile's hide button).
  overlay?: ReactNode;
  // More on the item's link (Discover's press-and-hold handlers and its
  // callout/drag suppression); onClick runs before onOpen, className is added.
  linkProps?: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href">;
  // The item's DOM id (an /activity card: the #anchor a home card links to)
  // and classes added to it (its arrival highlight).
  id?: string;
  className?: string;
}

/** A section heading + row; renders nothing when there are no items. */
export function PosterRowSection({
  id,
  heading,
  action,
  items,
  eager = 5,
  className = "",
  shape = "poster",
  ...rest
}: {
  // Prefix for the heading id ("discover" → "discover-heading").
  id: string;
  heading: ReactNode;
  // Right of the heading (a "See all" link).
  action?: ReactNode;
  items: PosterRowItem[];
  // How many posters load eagerly (the first screenful).
  eager?: number;
  className?: string;
  shape?: PosterRowShape;
  // data-* attributes for the section (e.g. data-discover).
  [data: `data-${string}`]: string | boolean | undefined;
}) {
  if (items.length === 0) return null;
  const headingId = `${id}-heading`;
  return (
    <section aria-labelledby={headingId} className={className} {...rest}>
      {action ? (
        <div className={`${POSTER_ROW_HEADING_GAP} flex items-center justify-between`}>
          <h2 id={headingId} className={sectionHeading}>
            {heading}
          </h2>
          {action}
        </div>
      ) : (
        <h2 id={headingId} className={`${POSTER_ROW_HEADING_GAP} ${sectionHeading}`}>
          {heading}
        </h2>
      )}
      <PosterRow items={items} labelledBy={headingId} eager={eager} shape={shape} />
    </section>
  );
}

/** Just the scrolling row (for a section that draws its own heading; /activity's strips). */
export function PosterRow({
  items,
  labelledBy,
  eager = 5,
  shape = "poster",
  label,
  sizes,
}: {
  items: PosterRowItem[];
  labelledBy?: string;
  eager?: number;
  shape?: PosterRowShape;
  // The row's accessible name when no heading labels it.
  label?: string;
  // The images' `sizes` instead of the shape's (a row of wider cards, set
  // with each item's `width`: the show page's seasons).
  sizes?: string;
}) {
  const still = shape === "still";
  return (
    <ul
      // Focusable so the row can be scrolled with the arrow keys.
      tabIndex={0}
      aria-labelledby={labelledBy}
      aria-label={labelledBy ? undefined : label}
      className={`${posterRowClass} focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40`}
    >
      {items.map((item, i) => (
        <li
          key={item.key}
          id={item.id}
          className={`${item.width ?? (still ? POSTER_ROW_STILL_WIDTH : POSTER_ROW_CARD_WIDTH)} relative shrink-0 snap-start ${item.className ?? ""}`}
        >
          <Link
            {...item.linkProps}
            href={item.href}
            prefetch={false}
            aria-label={item.label}
            className={`block ${item.linkProps?.className ?? ""}`}
            onClick={(e) => {
              item.linkProps?.onClick?.(e);
              if (!e.defaultPrevented) item.onOpen?.();
            }}
          >
            {item.art ? (
              item.art
            ) : still ? (
              <EpisodeArt
                stillUrl={item.stillUrl ?? null}
                backdropUrl={item.backdropUrl ?? null}
                posterUrl={item.posterUrl}
                sizes={sizes ?? POSTER_ROW_STILL_SIZES}
                priority={i < eager}
                className="rounded-md"
              />
            ) : (
              <Poster
                url={item.posterUrl}
                sizes={sizes ?? POSTER_ROW_IMAGE_SIZES}
                priority={i < eager}
                draggable={item.linkProps?.draggable === false ? false : undefined}
              />
            )}
            {!item.byline && item.caption && <div className="mt-1">{item.caption}</div>}
          </Link>
          {item.overlay}
          {item.byline && <div className="mt-1">{item.byline}</div>}
          {item.byline && item.caption && (
            <Link href={item.href} prefetch={false} tabIndex={-1} aria-hidden className="block">
              {item.caption}
            </Link>
          )}
        </li>
      ))}
      {/* With the 8px gap, restores the 16px right inset at the end of the
          row (end padding on a scroller is unreliable in Safari). */}
      <li aria-hidden className="w-2 shrink-0" />
    </ul>
  );
}

/** The row's loading placeholder: heading bar + posters (+ caption lines). */
export function PosterRowSkeleton({
  captionLines = 0,
  className = "",
}: {
  captionLines?: 0 | 1 | 2;
  className?: string;
}) {
  return (
    <div aria-hidden className={`animate-pulse ${className}`}>
      <div className={`${POSTER_ROW_HEADING_GAP} h-5 w-20 rounded bg-raised`} />
      <ul className={`${posterRowClass} overflow-hidden`}>
        {Array.from({ length: 5 }).map((_, i) => (
          <li key={i} className={`${POSTER_ROW_CARD_WIDTH} shrink-0`}>
            <div className="aspect-[2/3] w-full rounded-md bg-raised" />
            {captionLines > 0 && (
              <div className="mt-1 flex flex-col">
                {Array.from({ length: captionLines }).map((_, j) => (
                  <div key={j} className="flex h-4 items-center">
                    <div className="h-2.5 w-4/5 rounded bg-raised" />
                  </div>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
