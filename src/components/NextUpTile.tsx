"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import EpisodeArt from "@/components/EpisodeArt";
import { WATCHING_IMAGE_SIZES } from "@/components/watchingGrid";
import { useSettledLogo } from "@/components/HomeLogos";
import { logoSources } from "@/lib/tmdbCdnImage";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";
import type { ShowLogo } from "@/lib/showLogo";
import { NEXT_UP_LOGO, logoLayout, type LogoSizing } from "@/lib/logoSize";
import type { WatchingShow } from "@/lib/watching";
import type { useNextUpHold } from "@/components/NextUpMenu";

/**
 * The show's title in a box of fixed height: its logo when the server knew
 * one (src/lib/showLogo.ts peekShowLogo), else (and until the logo has
 * loaded) the text title, truncated. The box never changes size, so nothing
 * moves when the logo arrives; the text fades out under it.
 */
export function TileTitle({
  title,
  logo: given,
  tmdbId,
  height,
  textClass,
  lines = 1,
  sizing = NEXT_UP_LOGO,
}: {
  title: string;
  logo?: ShowLogo;
  // The show: a logo that arrives after the page rendered (HomeLogos) is
  // faded in over the text title.
  tmdbId?: number;
  height: number;
  // How big the logo is drawn (lib/logoSize: by area, by its content box).
  sizing?: LogoSizing;
  textClass: string;
  // The text title's lines: 2 lets a long name wrap, growing upward over
  // the picture from where a logo's foot would be (the box keeps the logo's
  // height, so nothing below moves); an ellipsis only past two lines.
  lines?: 1 | 2;
}) {
  const settled = useSettledLogo(tmdbId);
  const logo = given ?? settled;
  const [loaded, setLoaded] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    // Already in the cache (a client navigation back home): no fade.
    if (img.current?.complete && img.current.naturalWidth > 0) setLoaded(true);
  }, [logo?.url]);
  // The logo's content sized by area (lib/logoSize), anchored bottom-left,
  // growing upward over the picture; the text box below keeps `height`.
  const fit = logo ? logoLayout(logo.aspectRatio, logo.box, sizing) : null;
  return (
    <span className="relative flex min-w-0 items-end" style={{ height }}>
      <span
        className={`${lines === 2 ? "absolute inset-x-0 bottom-0 line-clamp-2 break-words" : "block min-w-0 truncate"} ${textClass} transition-opacity duration-150 motion-reduce:transition-none ${
          logo && loaded ? "opacity-0" : "opacity-100"
        }`}
      >
        {title}
      </span>
      {logo && fit && (
        <span
          aria-hidden
          className="absolute bottom-0 left-0 block overflow-hidden drop-shadow-[0_1px_2px_rgb(0_0_0_/_0.6)]"
          style={{ width: fit.w, height: fit.h, maxWidth: "100%" }}
        >
          {/* Straight from TMDB's image CDN (lib/tmdbCdnImage), never through
              the image optimizer: no server work for a logo. The image is
              the content box plus its padding, shifted to it. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={img}
            {...logoSources(logo.url)}
            sizes={`${Math.ceil(fit.imgW)}px`}
            alt=""
            width={Math.round(fit.imgW)}
            height={Math.round(fit.imgH)}
            decoding="async"
            draggable={false}
            onLoad={() => setLoaded(true)}
            style={{ position: "absolute", left: -fit.left, top: -fit.top, width: fit.imgW, height: fit.imgH, maxWidth: "none" }}
            className={`transition-opacity duration-150 motion-reduce:transition-none ${logo.invert ? "brightness-0 invert" : ""} ${
              loaded ? "opacity-100" : "opacity-0"
            }`}
          />
        </span>
      )}
    </span>
  );
}

/**
 * "S7E2" set apart from the episode's title by its face, never by dimming
 * (both at the line's colour): the app's monospace stack (Tailwind's
 * font-mono, as the show page's id line), semibold, a little tracked,
 * tabular figures. Also Activity's single-episode line (FriendsRow).
 */
export const SE_FACE = "font-mono font-semibold tracking-[0.03em] tabular-nums";
const SE_CLASS = `${SE_FACE} text-[13px]`;

/**
 * "S7E2" always in full (SE_CLASS), then the episode's title (or
 * "Upcoming · Jan 24", quieter) cut at the end, on one baseline, no dot.
 */
function EpisodeLine({ label, name, quiet }: { label: string; name: string; quiet: boolean }) {
  return (
    <span className="flex min-w-0 items-baseline gap-1.5 text-[13px] leading-[18px] text-gray-300">
      <span className={`shrink-0 ${SE_CLASS}`}>{label}</span>
      <span className={`min-w-0 truncate ${quiet ? "opacity-70" : ""}`}>{name}</span>
    </span>
  );
}

/**
 * The check (log this episode): a small glass disc (.glass-float, the
 * floating buttons' glass) drawn 36px, on a 44px target, at the image's
 * bottom-right, with room around it so a scroll that starts near it isn't a
 * tap on it any more than before.
 */
function CheckButton({ label, onLog }: { label: string; onLog: () => void }) {
  return (
    <button
      type="button"
      onClick={onLog}
      aria-label={`Log ${label}`}
      className="press-grow absolute bottom-1 right-1 z-10 flex h-11 w-11 items-center justify-center rounded-full"
    >
      <span className="glass-float glass-float-icon flex h-9 w-9 items-center justify-center rounded-full">
        <CheckIcon strokeWidth={2.5} className="h-[18px] w-[18px]" />
      </span>
    </button>
  );
}

export interface TileProps {
  show: WatchingShow;
  href: string;
  label: string;
  episodeName: string;
  upcoming: boolean;
  onLog: () => void;
  // The hold menu's handlers and its pieces (NextUpMenu).
  cardProps: ReturnType<typeof useNextUpHold>["cardProps"];
  menuButton: React.ReactNode;
  menu: React.ReactNode;
}

/**
 * A Next up tile: no card, as the Activity row's. The 16:9 still with the
 * show hero's gradient at its foot carrying the title logo (or the show's
 * name, up to two lines) and the check, a small glass disc, on the image;
 * "S7E2 Title" under it on the page, 10px clear of what follows. Keeps the
 * hold menu, the FLIP key, the upcoming card's line and no check on an
 * upcoming card.
 */
export default function NextUpTile(p: TileProps) {
  const { show, href, label, episodeName, upcoming } = p;
  const aria = `${show.title} ${label}${upcoming ? `, ${episodeName}` : ""}`;
  const link = (children: React.ReactNode, className = "block") => (
    <Link href={href} prefetch={false} draggable={false} aria-label={aria} className={`${className} [-webkit-user-drag:none]`}>
      {children}
    </Link>
  );
  return (
    <div
      {...p.cardProps}
      data-next-up-card
      data-flip-key={show.tmdbId}
      className="press-card relative select-none [-webkit-touch-callout:none] [-webkit-user-select:none]"
    >
      <div className="relative overflow-hidden rounded-xl bg-raised">
        {link(
          <>
            <EpisodeArt
              stillUrl={show.stillUrl}
              backdropUrl={show.backdropUrl}
              posterUrl={show.posterUrl}
              sizes={WATCHING_IMAGE_SIZES}
            />
            {/* The show hero's gradient (src/app/show/[tmdbId]/page.tsx), tall
                enough behind a two-line text title. */}
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-background via-background/40 to-transparent"
            />
            <span className={`absolute inset-x-0 bottom-0 pb-2 pl-2.5 ${upcoming ? "pr-2.5" : "pr-12"}`}>
              <TileTitle
                title={show.title}
                logo={show.logo}
                tmdbId={show.tmdbId}
                height={24}
                textClass="text-sm font-semibold leading-tight text-white"
                lines={2}
              />
            </span>
          </>,
        )}
        {!upcoming && <CheckButton label={label} onLog={p.onLog} />}
      </div>
      {link(
        <EpisodeLine label={label} name={episodeName} quiet={upcoming} />,
        // 10px more under the line than the grid's own 12px gap gives: the
        // next row (or the page's end) sits clear of the text.
        "mt-1.5 mb-2.5 block px-0.5",
      )}
      {p.menuButton}
      {p.menu}
    </div>
  );
}
