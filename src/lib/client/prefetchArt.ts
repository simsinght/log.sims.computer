"use client";

import { getImageProps } from "next/image";
import { isTmdbImage, tmdbSources, type TmdbArt } from "@/lib/tmdbCdnImage";

/**
 * Starts loading an image the way EpisodeArt / ArtImage will draw it
 * (TmdbImage: TMDB's sized copies, the same srcset and sizes, so the
 * browser picks the same copy for this screen), so the element that renders
 * it next finds it in the cache. One request; nothing when there is no URL.
 * Fire and forget.
 */
export function prefetchArt(src: string | null | undefined, sizes: string, art: TmdbArt = "wide"): void {
  if (!src || typeof window === "undefined") return;
  const img = new window.Image();
  img.decoding = "async";
  img.sizes = sizes;
  if (isTmdbImage(src)) {
    const { src: fallback, srcSet } = tmdbSources(src, art);
    img.srcset = srcSet;
    img.src = fallback;
    return;
  }
  const { props } = getImageProps({ src, alt: "", fill: true, sizes });
  if (props.sizes) img.sizes = props.sizes;
  if (props.srcSet) img.srcset = props.srcSet;
  img.src = props.src;
}
