import ArtImage from "@/components/ArtImage";
import { TvIcon } from "@/components/ui/icons/TvIcon";

/**
 * An episode's 16:9 image with the fallbacks the app uses everywhere: the
 * episode still, else the show's backdrop (both 16:9, filling the frame), else
 * the 2:3 poster shown whole inside the frame (cropping a poster to 16:9 cuts
 * faces in half), else a neutral placeholder. The frame's aspect ratio is fixed
 * by CSS, so nothing shifts when (or whether) an image loads. When the URL
 * changes in place (a Next up tile moving to the next episode), the frame
 * shows the loading grey until the new image is in, never the old one
 * (ArtImage).
 *
 * No "use client": rendered from server pages and from client lists alike.
 */
export default function EpisodeArt({
  stillUrl,
  backdropUrl,
  posterUrl,
  sizes,
  priority = false,
  className = "",
}: {
  stillUrl: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
  sizes: string;
  priority?: boolean;
  className?: string;
}) {
  const wide = stillUrl ?? backdropUrl;
  return (
    <div
      className={`relative aspect-video w-full overflow-hidden bg-raised ${className}`}
    >
      {wide ? (
        <ArtImage src={wide} art="wide" sizes={sizes} priority={priority} className="object-cover" />
      ) : posterUrl ? (
        <ArtImage src={posterUrl} art="poster" sizes={sizes} priority={priority} className="object-contain" />
      ) : (
        <div className="flex h-full items-center justify-center text-gray-600">
          <TvIcon className="h-1/3 max-h-10 w-auto" />
        </div>
      )}
    </div>
  );
}
