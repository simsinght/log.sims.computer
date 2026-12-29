"use client";

import { getImageProps } from "next/image";

/**
 * Starts loading an image the way a `next/image` with `fill` and `sizes`
 * will ask for it (EpisodeArt / ArtImage), so the element that renders it
 * next finds it in the cache: the same `/_next/image` srcset and sizes, and
 * the browser picks the same candidate for this screen. One request; nothing
 * when there is no URL. Fire and forget.
 */
export function prefetchArt(src: string | null | undefined, sizes: string): void {
  if (!src || typeof window === "undefined") return;
  const { props } = getImageProps({ src, alt: "", fill: true, sizes });
  const img = new window.Image();
  img.decoding = "async";
  if (props.sizes) img.sizes = props.sizes;
  if (props.srcSet) img.srcset = props.srcSet;
  img.src = props.src;
}
