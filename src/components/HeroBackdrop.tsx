import Image from "next/image";
import { SHOW_HERO_BOX } from "@/components/showHero";

// No "use client": the show and season pages (server components) draw it.

/** The picture's tone: 0 as TMDB has it, 1 a touch down (the default), 2 a bit more. */
export const HERO_DIM = { 0: "", 1: "opacity-[.86]", 2: "opacity-75" } as const;
export type HeroDim = keyof typeof HERO_DIM;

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
