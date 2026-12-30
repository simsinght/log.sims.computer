import type { Ref, SyntheticEvent } from "react";
import Image from "next/image";
import { preload } from "react-dom";
import { isTmdbImage, tmdbSources, type TmdbArt } from "@/lib/tmdbCdnImage";

// No "use client": server and client components render it.

/**
 * An image filling its (positioned) box, as a next/image `fill` does, for
 * artwork: a TMDB image is a plain `img` on TMDB's own sized copies
 * (src/lib/tmdbCdnImage tmdbSources), chosen by the browser from `sizes`,
 * so tvlog's server does no image-optimizer job for it; anything else (not
 * expected) still goes through next/image. `priority`: loaded eagerly at
 * high priority and preloaded from the document's head (LCP art: a hero, a
 * page's header poster); otherwise lazily.
 */
export default function TmdbImage({
  src,
  art,
  sizes,
  priority = false,
  alt = "",
  className = "",
  draggable,
  ref,
  onLoad,
  onError,
  ...data
}: {
  src: string;
  art: TmdbArt;
  sizes: string;
  priority?: boolean;
  alt?: string;
  className?: string;
  draggable?: boolean;
  ref?: Ref<HTMLImageElement>;
  onLoad?: (e: SyntheticEvent<HTMLImageElement>) => void;
  onError?: (e: SyntheticEvent<HTMLImageElement>) => void;
  [data: `data-${string}`]: string | undefined;
}) {
  if (!isTmdbImage(src)) {
    return (
      <Image
        ref={ref}
        src={src}
        alt={alt}
        fill
        sizes={sizes}
        {...(priority ? { priority: true } : { loading: "lazy" as const })}
        className={className}
        draggable={draggable}
        onLoad={onLoad}
        onError={onError}
        {...data}
      />
    );
  }
  const { src: fallback, srcSet } = tmdbSources(src, art);
  if (priority) preload(fallback, { as: "image", imageSrcSet: srcSet, imageSizes: sizes, fetchPriority: "high" });
  return (
    // loading, sizes and srcset before src (as next/image orders them): an
    // element created on the client must not start on `src` first.
    // eslint-disable-next-line @next/next/no-img-element -- TMDB's own sized copies; no optimizer job
    <img
      ref={ref}
      alt={alt}
      {...(priority ? { fetchPriority: "high" as const } : { loading: "lazy" as const })}
      decoding="async"
      sizes={sizes}
      srcSet={srcSet}
      src={fallback}
      draggable={draggable}
      onLoad={onLoad}
      onError={onError}
      className={`absolute inset-0 h-full w-full ${className}`}
      style={{ color: "transparent" }}
      {...data}
    />
  );
}
