import type { PosterRowItem } from "@/components/PosterRow";
import type { Favorite } from "@/lib/favorites";
import { episodeHref, seasonHref, showHref } from "@/lib/routes";

// Shows as bare posters; a season or an episode gets one short caption line
// ("S2", "Specials", "S1E4") so it reads apart from the show itself.
export function favoriteItem(f: Favorite): PosterRowItem {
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
    key: f.rkey,
    href:
      f.season === null
        ? showHref(f.tmdbId)
        : f.episode === null
          ? seasonHref(f.tmdbId, f.season)
          : episodeHref(f.tmdbId, f.season, f.episode),
    posterUrl: f.posterUrl,
    label: caption ? `${title} ${caption}` : title,
    ...(caption
      ? { caption: <p className="truncate text-xs leading-4 text-gray-400">{caption}</p> }
      : {}),
  };
}

