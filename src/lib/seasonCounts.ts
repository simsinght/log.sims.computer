import type { EpisodeRef } from "@/lib/nextEpisode";

// The show page's season list and season row share these (client-safe: no
// server imports).

/** Distinct watched episodes per season number. */
export function seasonWatchedCounts(watched: readonly EpisodeRef[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const key of new Set(watched.map((w) => `${w.seasonNumber}-${w.episodeNumber}`))) {
    const s = Number(key.split("-")[0]);
    counts.set(s, (counts.get(s) ?? 0) + 1);
  }
  return counts;
}

/** "2023 · 6 episodes" (either part may be missing; "" when both are). */
export function seasonCountLine(season: { airYear: string | null; episodeCount: number }): string {
  return [
    season.airYear,
    season.episodeCount > 0
      ? `${season.episodeCount} ${season.episodeCount === 1 ? "episode" : "episodes"}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The seasons heading: "Seasons", or "5 Seasons" once there are more than
 * two. `realSeasons` counts numbered seasons only: Specials (season 0) is
 * listed but never counted.
 */
export function seasonsHeading(realSeasons: number): string {
  return realSeasons > 2 ? `${realSeasons} Seasons` : "Seasons";
}
