import type { Favorite } from "@/lib/favorites";
import { episodeHref, seasonHref, showHref } from "@/lib/routes";

/**
 * Where a favorite links and its short caption: a show is the bare poster
 * (no caption), a season "S2" (or "Specials"), an episode "S2E5", so it
 * reads apart from the show itself.
 */
export function favoriteLink(f: Favorite): { href: string; title: string; caption: string | null; label: string } {
  const title = f.title ?? "Untitled";
  const caption =
    f.season === null
      ? null
      : f.episode === null
        ? f.season === 0
          ? "Specials"
          : `S${f.season}`
        : `S${f.season}E${f.episode}`;
  return {
    href:
      f.season === null
        ? showHref(f.tmdbId)
        : f.episode === null
          ? seasonHref(f.tmdbId, f.season)
          : episodeHref(f.tmdbId, f.season, f.episode),
    title,
    caption,
    label: caption ? `${title} ${caption}` : title,
  };
}
