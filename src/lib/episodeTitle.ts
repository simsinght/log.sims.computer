/** TMDB's stand-in names ("Episode 4", "Ep. 4") say nothing the S#E# doesn't. */
export function isPlaceholderEpisodeTitle(title: string, episode: number | null): boolean {
  const m = /^(?:episode|ep\.?)\s*(\d+)$/i.exec(title.trim());
  return !!m && (episode === null || Number(m[1]) === episode);
}

/** The title worth a line of its own, or null (missing, blank or a stand-in). */
export function shownEpisodeTitle(title: string | null | undefined, episode: number | null): string | null {
  const t = title?.trim();
  return t && !isPlaceholderEpisodeTitle(t, episode) ? t : null;
}
