/**
 * History's Seasons and Shows rows with the account's own rating of each
 * (the season's own, the show's own; no inheritance), from the appview's
 * ratings (one primary-key range, readers.ratingValuesFor; none when the
 * index doesn't hold the account's ratings). Never a PDS read.
 */
import { ratingValuesFor } from "@/lib/appview/readers";
import type { HistorySeasonsPage } from "@/lib/historySeasons";
import type { HistoryShowsPage } from "@/lib/historyShows";

export function withSeasonRatings(did: string, page: HistorySeasonsPage): HistorySeasonsPage {
  if (page.seasons.length === 0) return page;
  const r = ratingValuesFor(did);
  if (r.size === 0) return page;
  return {
    ...page,
    seasons: page.seasons.map((s) => {
      const rating = r.get(`${s.tmdbId}-s${s.season}`);
      return rating ? { ...s, rating } : s;
    }),
  };
}

export function withShowRatings(did: string, page: HistoryShowsPage): HistoryShowsPage {
  if (page.shows.length === 0) return page;
  const r = ratingValuesFor(did);
  if (r.size === 0) return page;
  return {
    ...page,
    shows: page.shows.map((s) => {
      const rating = r.get(String(s.tmdbId));
      return rating ? { ...s, rating } : s;
    }),
  };
}
