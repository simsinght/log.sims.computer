/**
 * tvlog is TV only. The record schema (lexicons/at.stim.tv.log.json) keeps
 * `mediaType` as an open set with knownValues "movie" and "tv", so another
 * writer, an earlier import, or a later version can leave records of other
 * media types in an account. This is the one rule every reader applies to a
 * diary record (or a shared watchlist entry): it is the app's only if its
 * mediaType is "tv". Anything else (a movie, an unknown value) is skipped
 * silently: never shown, never counted, never rewritten, never deleted (the
 * one exception is the explicit movie removal, src/lib/import/movieRemoval.ts,
 * which reads the raw records on purpose).
 *
 * Popfeed listItems carry the same rule as creativeWorkType "tv_show"
 * (records.ts matchesWork); the appview's SQL spells it media_type = 'tv'.
 *
 * No imports, so standalone checks and pure modules can use it.
 */
export const TV = "tv";
export type TvMediaType = typeof TV;

export function isTvMediaType(v: unknown): v is TvMediaType {
  return v === TV;
}

/** The listItem side of the rule: a Popfeed listItem for a TV show. */
export const TV_SHOW_WORK_TYPE = "tv_show";

export function isTvShowItem(value: Record<string, unknown>): boolean {
  return value.creativeWorkType === TV_SHOW_WORK_TYPE;
}
