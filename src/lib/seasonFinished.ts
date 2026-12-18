/**
 * Whether a log just finished a season: before it, some aired episode of the
 * season was unwatched, and after it (the logged episode, plus every earlier
 * one when a catch-up ran with it) none is. Offers "Rate season" once, at the
 * moment the season is done, never on a rewatch of a finished season. Pure.
 */
export function seasonJustFinished(input: {
  episodes: readonly { episodeNumber: number; airDate: string | null }[];
  // "<season>-<episode>" keys watched before this log.
  watchedBefore: ReadonlySet<string>;
  logged: number;
  season: number;
  // A catch-up also logged every earlier unwatched aired episode.
  caughtUp: boolean;
  // YYYY-MM-DD.
  today: string;
}): boolean {
  const aired = input.episodes.filter((e) => e.airDate !== null && e.airDate <= input.today);
  const before = aired.filter((e) => !input.watchedBefore.has(`${input.season}-${e.episodeNumber}`));
  if (before.length === 0) return false;
  const after = before.filter(
    (e) => e.episodeNumber !== input.logged && !(input.caughtUp && e.episodeNumber < input.logged),
  );
  return after.length === 0;
}
