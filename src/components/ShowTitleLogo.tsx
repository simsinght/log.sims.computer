import Image from "next/image";
import type { ShowLogo } from "@/lib/showLogo";

// No "use client": the show and episode pages (server components) draw it.

/**
 * A show's title art (src/lib/showLogo.ts) in a box reserved from its
 * aspect ratio: at most `maxHeight` tall and `maxWidth` wide (a wide logo is
 * shorter, a tall one capped by height), left-aligned, so nothing moves when
 * it loads. `alt` names it (the show's title). Dark monochrome art is drawn
 * white.
 */
export default function ShowTitleLogo({
  logo,
  alt,
  maxHeight,
  maxWidth = "100%",
  priority = false,
}: {
  logo: ShowLogo;
  alt: string;
  maxHeight: number;
  maxWidth?: string;
  priority?: boolean;
}) {
  const natural = Math.round(maxHeight * logo.aspectRatio);
  return (
    <span
      className="relative block"
      // A definite width (its natural size at maxHeight), capped by the
      // container: a percentage alone would collapse in a shrink-to-fit row.
      style={{ aspectRatio: String(logo.aspectRatio), width: `${natural}px`, maxWidth }}
    >
      <Image
        src={logo.url}
        alt={alt}
        fill
        sizes={`${Math.min(400, natural)}px`}
        priority={priority}
        draggable={false}
        className={`object-contain object-left ${logo.invert ? "brightness-0 invert" : ""}`}
      />
    </span>
  );
}
