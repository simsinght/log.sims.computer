import Image from "next/image";
import { SHOW_HERO_BOX } from "@/components/showHero";

// No "use client": the show and season pages (server components) draw it.

/** The picture's tone: 0 as TMDB has it, 1 a touch down (the default), 2 a bit more. */
export const HERO_DIM = { 0: "", 1: "opacity-[.86]", 2: "opacity-75" } as const;
export type HeroDim = keyof typeof HERO_DIM;

/**
 * The TMDB size the hero's picture is fetched at (the pages build the URL).
 * w1280 (1280x720, ~120-190 KB) rather than "original" (1920 or 3840 wide,
 * 0.4-1.5 MB): sharp's first resize of an original cost ~100-140 ms here and
 * 1.5-2 s on the production server; of a w1280, ~40 ms (~0.6 s there). On a
 * 402pt 3x phone the box is ~402x350 pt and the 16:9 picture covers it at
 * ~622x350 pt, so 720 rows are ~2 device px per point: crisp at 2x, a touch
 * soft at 3x (under the dim and the fade). TMDB has no size between w1280
 * and original. The poster lightbox's full-size link is separate.
 */
export const HERO_BACKDROP_SIZE = "w1280";

/**
 * The show and season pages' "hero" backdrop (src/components/showHero.ts):
 * 40% of the screen, up under the status bar in the installed app, a light
 * shade at the top for the clock and the wordmark, and a long eased fade
 * into the page over its lower 60% (globals.css `.show-hero-*`). The poster
 * and title block after it pull up over the fade (SHOW_HERO_PULL).
 */
export default function HeroBackdrop({ url, dim = 1 }: { url: string; dim?: HeroDim }) {
  return (
    <div className={SHOW_HERO_BOX} data-show-hero>
      <Image src={url} alt="" fill sizes="100vw" className={`object-cover object-center ${HERO_DIM[dim]}`} priority />
      <div className="show-hero-top absolute inset-x-0 top-0" />
      <div className="show-hero-fade absolute inset-0" />
    </div>
  );
}
