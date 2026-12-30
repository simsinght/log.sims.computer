"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { logoSources } from "@/lib/tmdbCdnImage";
import type { ShowLogo } from "@/lib/showLogo";

/**
 * A show's title art (src/lib/showLogo.ts) in a box reserved from its
 * aspect ratio: at most `maxHeight` tall and `maxWidth` wide (a wide logo is
 * shorter, a tall one capped by height), left-aligned. Until the art has
 * loaded (and for good if it fails) the show's title shows as text in that
 * box, in the surrounding text style, truncated; the art then fades in over
 * it (NextUpTile's TileTitle on home-tiles does the same). A title wider
 * than the box widens it while it shows (readable beats steady), so a
 * narrow logo can pull what follows it in a little when it arrives. The text
 * is the accessible name; the art is hidden from assistive tech. Dark
 * monochrome art is drawn white.
 */
export default function ShowTitleLogo({
  logo,
  title,
  maxHeight,
  maxWidth = "100%",
  priority = false,
}: {
  logo: ShowLogo;
  title: string;
  maxHeight: number;
  maxWidth?: string;
  priority?: boolean;
}) {
  // "instant": already in the cache when hydrated or mounted (no fade).
  const [state, setState] = useState<"loading" | "fade" | "instant" | "failed">("loading");
  const img = useRef<HTMLImageElement>(null);
  useLayoutEffect(() => {
    const el = img.current;
    if (el?.complete) setState(el.naturalWidth > 0 ? "instant" : "failed");
    else setState("loading");
  }, [logo.url]);
  const shown = state === "fade" || state === "instant";
  const fade = state === "instant" ? "" : "transition-opacity duration-150 motion-reduce:transition-none";
  const natural = Math.round(maxHeight * logo.aspectRatio);
  return (
    <span className="relative grid min-w-0 grid-cols-[minmax(0,auto)] items-end">
      <span
        aria-hidden
        className="relative col-start-1 row-start-1 block"
        // A definite width (its natural size at maxHeight), capped by the
        // container: a percentage alone would collapse in a shrink-to-fit row.
        style={{ aspectRatio: String(logo.aspectRatio), width: `${natural}px`, maxWidth }}
      >
        {/* Straight from TMDB's image CDN (lib/tmdbCdnImage), never through the
            image optimizer: no server work for a logo. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          ref={img}
          {...logoSources(logo.url)}
          sizes={`${Math.min(400, natural)}px`}
          alt=""
          decoding="async"
          {...(priority ? { fetchPriority: "high" as const } : { loading: "lazy" as const })}
          draggable={false}
          onLoad={() => setState((s) => (s === "loading" ? "fade" : s))}
          onError={() => setState("failed")}
          className={`absolute inset-0 h-full w-full object-contain object-left ${logo.invert ? "brightness-0 invert" : ""} ${fade} ${
            shown ? "opacity-100" : "opacity-0"
          }`}
        />
      </span>
      {/* Out of the flow once the art shows, so the box is the art's again. */}
      <span
        className={`col-start-1 row-start-1 block min-w-0 truncate ${fade} ${
          shown ? "absolute inset-x-0 bottom-0 opacity-0" : "opacity-100"
        }`}
      >
        {title}
      </span>
    </span>
  );
}
