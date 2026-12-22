/**
 * Some seasons are named after the show itself ("Cyberpunk: Edgerunners 2",
 * "Show: Season 2", or just "Show"). Shown beside the show's title that reads
 * twice, so wherever the two titles appear together the season's name stands
 * alone instead.
 */

// What may follow the show's title for the season name still to count as a
// repeat: nothing, or (after a space or punctuation) a number, optionally
// after Season/Part/Book/Volume. "Dexterix" is not "Dexter" + "ix".
const REPEAT_TAIL =
  /^(?:[\s:·,–—-]+(?:(?:season|series|part|book|vol(?:ume)?\.?)\s*)?(?:\d+|[ivx]+)?)?$/i;

/** True when `seasonName` is the show's title, maybe plus a season number. */
export function seasonRepeatsShow(showTitle: string, seasonName: string): boolean {
  const show = showTitle.trim().toLowerCase();
  const season = seasonName.trim().toLowerCase();
  if (!show || !season.startsWith(show)) return false;
  return REPEAT_TAIL.test(season.slice(show.length));
}

/**
 * The show and season titles to show together: `show` is null when the
 * season's name already says the show's.
 */
export function showAndSeason(
  showTitle: string,
  seasonName: string,
): { show: string | null; season: string } {
  return seasonRepeatsShow(showTitle, seasonName)
    ? { show: null, season: seasonName }
    : { show: showTitle, season: seasonName };
}

/** One line of text: "Show — Season 2", or just the season's name. */
export function showSeasonText(showTitle: string, seasonName: string, sep = " — "): string {
  const t = showAndSeason(showTitle, seasonName);
  return t.show ? `${t.show}${sep}${t.season}` : t.season;
}

/**
 * The episode page title's prefix. The breadcrumb right above names the
 * season; when that is the plain "Season N" the number is already in view,
 * so the title says just "E1". A season with its own name ("Cyberpunk:
 * Edgerunners 2", "Specials", "Book One: Water") keeps "S2E1".
 */
export function episodeTitlePrefix(seasonName: string, season: number, episode: number): string {
  const plain = new RegExp(`^season\\s+0*${season}$`, "i").test(seasonName.trim());
  return plain ? `E${episode}` : `S${season}E${episode}`;
}
