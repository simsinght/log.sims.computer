/**
 * History's rows with the account's own marks on each: the rating (Seasons
 * and Shows rows) and the heart (Episodes, Seasons and Shows rows), always
 * of the row's own subject (the episode's, the season's own, the show's
 * own; no inheritance), from the appview's ratings and favorites (one range
 * each, readers.ratingValuesFor / favoriteKeysFor; none when the index
 * doesn't hold the account's). Never a PDS read.
 */
import { favoriteKeysFor, ratingValuesFor } from "@/lib/appview/readers";
import type { HistoryPage } from "@/lib/history";
import type { HistorySeasonsPage } from "@/lib/historySeasons";
import type { HistoryShowsPage } from "@/lib/historyShows";

export function withSeasonRatings(did: string, page: HistorySeasonsPage): HistorySeasonsPage {
  if (page.seasons.length === 0) return page;
  const r = ratingValuesFor(did);
  const f = favoriteKeysFor(did);
  if (r.size === 0 && f.size === 0) return page;
  return {
    ...page,
    seasons: page.seasons.map((s) => {
      const key = `${s.tmdbId}-s${s.season}`;
      const rating = r.get(key);
      return rating || f.has(key) ? { ...s, ...(rating ? { rating } : {}), ...(f.has(key) ? { favorite: true } : {}) } : s;
    }),
  };
}

export function withShowRatings(did: string, page: HistoryShowsPage): HistoryShowsPage {
  if (page.shows.length === 0) return page;
  const r = ratingValuesFor(did);
  const f = favoriteKeysFor(did);
  if (r.size === 0 && f.size === 0) return page;
  return {
    ...page,
    shows: page.shows.map((s) => {
      const key = String(s.tmdbId);
      const rating = r.get(key);
      return rating || f.has(key) ? { ...s, ...(rating ? { rating } : {}), ...(f.has(key) ? { favorite: true } : {}) } : s;
    }),
  };
}

/** Episodes rows: the heart of a favorite episode (episodes have no ratings). */
export function withEpisodeFavorites<P extends HistoryPage>(did: string, page: P): P {
  if (page.entries.length === 0) return page;
  const f = favoriteKeysFor(did);
  if (f.size === 0) return page;
  return {
    ...page,
    entries: page.entries.map((e) => (f.has(`${e.tmdbId}-s${e.season}e${e.episode}`) ? { ...e, favorite: true } : e)),
  };
}
