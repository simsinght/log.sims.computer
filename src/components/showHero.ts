// The show page's "hero" header (src/app/show/[tmdbId]/page.tsx), shared
// with its loading skeleton so nothing moves when the page arrives. No
// "use client": server components read these.

/**
 * The backdrop: 40% of the screen (280-400px), status bar included. The
 * box is content-box with the top inset as padding (.hero-under-header), so
 * its height here is that less --sat; from `sm` up, a fixed 24rem.
 */
export const SHOW_HERO_BOX =
  "hero-under-header relative w-full h-[calc(clamp(280px,40svh,400px)-var(--sat))] sm:h-96";

/** The poster at the left: 130px wide (2:3), over the fade's lower part. */
export const SHOW_HERO_POSTER_BOX =
  "relative aspect-[2/3] w-[130px] shrink-0 overflow-hidden rounded-md bg-gray-800 shadow-[0_6px_24px_rgb(0_0_0/0.55)] ring-1 ring-white/10 sm:w-40";

/** How far the title block's row rises into the backdrop (the poster's top). */
export const SHOW_HERO_PULL = "-mt-[92px]";
/** The left column's own drop, so the title starts low in the fade. */
export const SHOW_HERO_TEXT_DROP = "pt-[58px]";

/**
 * The hero action row's gaps (heart, then Log, then the list control):
 * set so the three sit an equal 22px apart edge to *visible* edge (the
 * heart's glyph leaves about 1.8px at its right, the star 2.4px at its
 * left; "Log" ends on its text, the list glyph starts 0.6px in).
 */
export const HERO_CONTROL_GAPS = { toRating: "ml-[18px]", toList: "ml-[21px]" } as const;
