"use client";

import { useLayoutEffect, useRef, useState } from "react";
import TmdbImage from "@/components/ui/TmdbImage";
import type { TmdbArt } from "@/lib/tmdbCdnImage";

/**
 * One fill image of EpisodeArt that may change in place: a tile kept by its
 * show (home's Next up) gets the next episode's URL after a log. A reused
 * <img> keeps painting the previous bitmap until the new one decodes, so the
 * old still sat under the new title. Here a new URL is a new element
 * (keyed), shown as the page-loading grey pulse until it has loaded, then
 * faded in (150ms; none with reduced motion). An image already in the cache
 * shows at once (checked before paint), and the first URL renders as
 * before, visible from the server HTML on.
 */
export default function ArtImage({
  src,
  art,
  sizes,
  priority,
  className,
}: {
  src: string;
  art: TmdbArt;
  sizes: string;
  priority: boolean;
  className: string;
}) {
  // The URL that may show; the first one always may.
  const [ready, setReady] = useState(src);
  const [fade, setFade] = useState(false);
  const img = useRef<HTMLImageElement>(null);
  const waiting = ready !== src;
  useLayoutEffect(() => {
    const el = img.current;
    if (ready !== src && el?.complete && el.naturalWidth > 0) {
      setFade(false);
      setReady(src);
    }
  }, [src, ready]);
  return (
    <>
      <TmdbImage
        key={src}
        ref={img}
        src={src}
        art={art}
        sizes={sizes}
        priority={priority}
        onLoad={() => {
          if (ready !== src) {
            setFade(true);
            setReady(src);
          }
        }}
        // A failed image ends the wait: the frame's own background, as before.
        onError={() => setReady(src)}
        data-art-state={waiting ? "loading" : "ready"}
        className={`${className} ${waiting ? "opacity-0" : "opacity-100"} ${
          fade ? "transition-opacity duration-150 motion-reduce:transition-none" : ""
        }`}
      />
      {waiting && <div aria-hidden className="absolute inset-0 animate-pulse bg-raised" data-art-loading />}
    </>
  );
}
