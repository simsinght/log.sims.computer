"use client";

import { useLayoutEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import EpisodeArt from "@/components/EpisodeArt";
import { WATCHING_IMAGE_SIZES } from "@/components/watchingGrid";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";
import type { ShowLogo } from "@/lib/showLogo";
import type { WatchingShow } from "@/lib/watching";
import type { useNextUpHold } from "@/components/NextUpMenu";

/** The Next up tile's looks: today's card ("now") and the redesign's three. */
export type TileVariant = "now" | "a" | "b" | "c";

/**
 * The show's title in a box of fixed height: its logo when the server knew
 * one (src/lib/showLogo.ts peekShowLogo), else (and until the logo has
 * loaded) the text title, truncated. The box never changes size, so nothing
 * moves when the logo arrives; the text fades out under it.
 */
export function TileTitle({
  title,
  logo,
  height,
  textClass,
  lines = 1,
}: {
  title: string;
  logo?: ShowLogo;
  height: number;
  textClass: string;
  // The text title's lines: 2 lets a long name wrap, growing upward over
  // the picture from where a logo's foot would be (the box keeps the logo's
  // height, so nothing below moves); an ellipsis only past two lines.
  lines?: 1 | 2;
}) {
  const [loaded, setLoaded] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    // Already in the cache (a client navigation back home): no fade.
    if (img.current?.complete && img.current.naturalWidth > 0) setLoaded(true);
  }, [logo?.url]);
  const natural = logo ? Math.round(height * logo.aspectRatio) : 0;
  return (
    <span className="relative flex min-w-0 items-end" style={{ height }}>
      <span
        className={`${lines === 2 ? "absolute inset-x-0 bottom-0 line-clamp-2 break-words" : "block min-w-0 truncate"} ${textClass} transition-opacity duration-150 motion-reduce:transition-none ${
          logo && loaded ? "opacity-0" : "opacity-100"
        }`}
      >
        {title}
      </span>
      {logo && (
        // Width and height, not `fill`: next/image then offers a 1x and a 2x
        // copy only (two possible optimizer jobs per logo, a short srcset).
        <Image
          ref={img}
          src={logo.url}
          alt=""
          aria-hidden
          width={natural}
          height={height}
          draggable={false}
          onLoad={() => setLoaded(true)}
          style={{ maxWidth: "100%" }}
          className={`absolute bottom-0 left-0 h-full w-auto object-contain object-left-bottom drop-shadow-[0_1px_2px_rgb(0_0_0_/_0.6)] transition-opacity duration-150 motion-reduce:transition-none ${
            logo.invert ? "brightness-0 invert" : ""
          } ${loaded ? "opacity-100" : "opacity-0"}`}
        />
      )}
    </span>
  );
}

/**
 * How "S7E2" is set apart from the episode's title on the line under a tile:
 * by its face, never by dimming (both at the line's colour). The app's
 * monospace stack (Tailwind's font-mono, as the show page's id line) with
 * tabular figures: 1 normal weight; 2 semibold, a little tracked; 3 medium
 * at 12px, so its x-height sits with the 13px title.
 */
export type SeStyle = 1 | 2 | 3;
/** The default (the owner may pick another in the preview). */
export const SE_STYLE: SeStyle = 3;

const SE_CLASS: Record<SeStyle, string> = {
  1: "font-mono text-[13px] font-normal tabular-nums",
  2: "font-mono text-[13px] font-semibold tracking-[0.03em] tabular-nums",
  3: "font-mono text-[12px] font-medium tabular-nums",
};

/** The S#E# label's classes for `se` (also Activity's single-episode line). */
export function seClass(se: SeStyle = SE_STYLE): string {
  return SE_CLASS[se];
}

/**
 * "S7E2" always in full, then the episode's title (or "Upcoming · Jan 24",
 * quieter) cut at the end, both at the line's colour; with `se` the label is
 * set in the monospace face (SeStyle), on the title's baseline, no dot.
 * Without `se`: as before (a medium label, a dot).
 */
function EpisodeLine({
  label,
  name,
  quiet,
  className,
  se,
}: {
  label: string;
  name: string;
  quiet: boolean;
  className: string;
  se?: SeStyle;
}) {
  if (se) {
    return (
      <span className={`flex min-w-0 items-baseline gap-1.5 text-[13px] leading-[18px] ${className}`}>
        <span className={`shrink-0 ${seClass(se)}`}>{label}</span>
        <span className={`min-w-0 truncate ${quiet ? "opacity-70" : ""}`}>{name}</span>
      </span>
    );
  }
  return (
    <span className={`flex min-w-0 ${className}`}>
      <span className="shrink-0 font-medium">{label}</span>
      <span className={`truncate ${quiet ? "opacity-70" : ""}`}>
        <span className="whitespace-pre"> · </span>
        {name}
      </span>
    </span>
  );
}

/**
 * The check (log this episode): a small glass disc (.glass-float, the
 * floating buttons' glass) drawn 36px, on a 44px target, at the image's
 * bottom-right, with room around it so a scroll that starts near it isn't a
 * tap on it any more than before.
 */
function CheckButton({ label, onLog, inline = false }: { label: string; onLog: () => void; inline?: boolean }) {
  return (
    <button
      type="button"
      onClick={onLog}
      aria-label={`Log ${label}`}
      className={`press-grow z-10 flex h-11 w-11 items-center justify-center rounded-full ${inline ? "relative" : "absolute bottom-1 right-1"}`}
    >
      <span className="glass-float glass-float-icon flex h-9 w-9 items-center justify-center rounded-full">
        <CheckIcon strokeWidth={2.5} className="h-[18px] w-[18px]" />
      </span>
    </button>
  );
}

export interface TileProps {
  show: WatchingShow;
  variant: Exclude<TileVariant, "now">;
  href: string;
  label: string;
  episodeName: string;
  upcoming: boolean;
  // Variant c's line: how S#E# is set apart (SeStyle).
  se?: SeStyle;
  onLog: () => void;
  // The hold menu's handlers and its pieces (NextUpMenu), as today's card.
  cardProps: ReturnType<typeof useNextUpHold>["cardProps"];
  menuButton: React.ReactNode;
  menu: React.ReactNode;
}

/**
 * The redesigned Next up tile, three ways (the owner picks one):
 *  a  the still fills the tile (4:3); the show hero's gradient at its foot
 *     carries the title logo and "S7E2 · Title"; the check sits on the
 *     image, bottom right. No footer, no outline.
 *  b  a quieter card: the 16:9 still with the logo on a gradient at its
 *     foot, a slim "S7E2 · Title" row under it with the check, no border.
 *  c  no card at all, like the Activity row's: the 16:9 still with the logo
 *     on its gradient and the check on the image; "S7E2 · Title" under it
 *     on the page.
 * All keep the hold menu, the FLIP key, the upcoming card's line and no
 * check on an upcoming card.
 */
export default function NextUpTile(p: TileProps) {
  const { show, variant, href, label, episodeName, upcoming } = p;
  const aria = `${show.title} ${label}${upcoming ? `, ${episodeName}` : ""}`;
  const link = (children: React.ReactNode, className = "block") => (
    <Link href={href} prefetch={false} draggable={false} aria-label={aria} className={`${className} [-webkit-user-drag:none]`}>
      {children}
    </Link>
  );
  const art = (extra = "") => (
    <EpisodeArt
      stillUrl={show.stillUrl}
      backdropUrl={show.backdropUrl}
      posterUrl={show.posterUrl}
      sizes={WATCHING_IMAGE_SIZES}
      className={extra}
    />
  );
  // The show hero's gradient (src/app/show/[tmdbId]/page.tsx), at the foot.
  const gradient =
    "pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-background via-background/40 to-transparent";
  const check = !upcoming && <CheckButton label={label} onLog={p.onLog} />;
  const title = (height: number, textClass: string, lines: 1 | 2 = 1) => (
    <TileTitle title={show.title} logo={show.logo} height={height} textClass={textClass} lines={lines} />
  );

  let body: React.ReactNode;
  let shellClass: string;
  if (variant === "a") {
    shellClass = "overflow-hidden rounded-xl bg-raised";
    body = (
      <>
        {link(
          <>
            {art("!aspect-[4/3]")}
            <span aria-hidden className={`${gradient} h-3/4`} />
            <span className={`absolute inset-x-0 bottom-0 flex flex-col gap-1 pb-2.5 pl-2.5 ${upcoming ? "pr-2.5" : "pr-12"}`}>
              {title(26, "text-[15px] font-semibold leading-tight text-white")}
              <EpisodeLine label={label} name={episodeName} quiet={upcoming} className="text-xs text-gray-200" />
            </span>
          </>,
        )}
        {check}
      </>
    );
  } else if (variant === "b") {
    shellClass = "overflow-hidden rounded-xl bg-surface";
    body = (
      <>
        <div className="relative">
          {link(
            <>
              {art()}
              <span aria-hidden className={`${gradient} h-1/2`} />
              <span className="absolute inset-x-0 bottom-0 px-2.5 pb-2">{title(24, "text-sm font-semibold leading-tight text-white")}</span>
            </>,
          )}
        </div>
        <div className="relative">
          {link(
            <EpisodeLine label={label} name={episodeName} quiet={upcoming} className="text-xs text-gray-300" />,
            `flex min-h-11 items-center pl-2.5 ${upcoming ? "pr-2.5" : "pr-12"}`,
          )}
          {/* The check in the text row, centred on it, not on the image. */}
          {check && <div className="absolute inset-y-0 right-0 flex items-center">{<CheckButton label={label} onLog={p.onLog} inline />}</div>}
        </div>
      </>
    );
  } else {
    shellClass = "";
    body = (
      <>
        <div className="relative overflow-hidden rounded-xl bg-raised">
          {link(
            <>
              {art()}
              <span aria-hidden className={`${gradient} h-2/3`} />
              <span className={`absolute inset-x-0 bottom-0 pb-2 pl-2.5 ${upcoming ? "pr-2.5" : "pr-12"}`}>
                {/* The text title stands in for a logo: up to two lines. */}
                {title(24, "text-sm font-semibold leading-tight text-white", 2)}
              </span>
            </>,
          )}
          {check}
        </div>
        {link(
          <EpisodeLine label={label} name={episodeName} quiet={upcoming} className="text-gray-300" se={p.se ?? SE_STYLE} />,
          // 10px more under the line than the grid's own 12px gap gives: the
          // next row (or the page's end) sits clear of the text.
          "mt-1.5 mb-2.5 block px-0.5",
        )}
      </>
    );
  }
  return (
    <div
      {...p.cardProps}
      data-next-up-card
      data-flip-key={show.tmdbId}
      className={`press-card relative select-none [-webkit-touch-callout:none] [-webkit-user-select:none] ${shellClass}`}
    >
      {body}
      {p.menuButton}
      {p.menu}
    </div>
  );
}
