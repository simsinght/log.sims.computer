/**
 * Pure record JSON → derived row functions, one per indexed collection. No
 * I/O and only pure, import-free relative modules (../favorites.ts), so
 * `node scripts/appview-check.ts` can exercise them standalone. A function returns null for a value that isn't usable as that
 * collection at all; a usable-but-sparse record still yields a row (the raw
 * JSON stays in `records` either way).
 *
 * The field rules mirror what the app's readers do today (records.ts
 * toWatchRecord / listWatchlist / listCurrentlyWatching, watchIndex.ts
 * toEpisodeWatch), so a later reader can switch to these rows without a
 * behaviour change.
 */

import { orderKeyOf } from "../fractionalIndex.ts";
import {
  FAVORITE_COLLECTION,
  FAVORITE_EPISODE_COLLECTION,
  FAVORITE_SEASON_COLLECTION,
  toFavorite,
  type Favorite,
} from "../favorites.ts";
import { FOLLOW_COLLECTION, toFollow, type Follow } from "../follows.ts";
import { RATING_COLLECTION, toRating, type Rating } from "../ratings.ts";
import { cleanDisplayName } from "../displayName.ts";

// The collections the appview indexes. Strings duplicated from
// src/lib/atproto/records.ts on purpose (that module pulls in TMDB and the
// SDK); scripts/appview-check.ts asserts they stay equal.
export const WATCH = "at.stim.tv.log";
export const LIST_ITEM = "at.stim.tv.listItem";
export const LIST = "at.stim.tv.list";
export const WATCHLIST_ITEM = "at.stim.tv.watchlistItem";
// Favorites: always public-repo records, even for a space-diary account.
// One collection per kind: shows (and legacy seasons/episodes), seasons, episodes.
export const FAVORITE = FAVORITE_COLLECTION;
export const FAVORITE_SEASON = FAVORITE_SEASON_COLLECTION;
export const FAVORITE_EPISODE = FAVORITE_EPISODE_COLLECTION;
// Follows on tvlog: always public-repo records too (src/lib/follows.ts).
export const FOLLOW = FOLLOW_COLLECTION;
// The account's settings record (at.stim.tv.settings/self, public repo):
// indexed for its displayName only (the members directory's tvlog name).
// Same string as src/lib/atproto/diaryMode.ts SETTINGS_COLLECTION.
export const SETTINGS = "at.stim.tv.settings";
// Ratings of shows and seasons: public-repo records too (src/lib/ratings.ts).
export const RATING = RATING_COLLECTION;
export const SETTINGS_KEY = "self";

export const INDEXED_COLLECTIONS = [
  WATCH,
  LIST_ITEM,
  LIST,
  WATCHLIST_ITEM,
  FAVORITE,
  FAVORITE_SEASON,
  FAVORITE_EPISODE,
  FOLLOW,
  SETTINGS,
  RATING,
] as const;
export type IndexedCollection = (typeof INDEXED_COLLECTIONS)[number];

// Collections that can appear on the public firehose (Jetstream). The shared
// watchlist only ever lives in a space.
export const PUBLIC_COLLECTIONS = [WATCH, LIST_ITEM, LIST, FAVORITE, FAVORITE_SEASON, FAVORITE_EPISODE, FOLLOW, SETTINGS, RATING] as const;

export function isIndexedCollection(c: string): c is IndexedCollection {
  return (INDEXED_COLLECTIONS as readonly string[]).includes(c);
}

export interface WatchRow {
  rkey: string;
  tmdbId: string;
  mediaType: string;
  season: number | null;
  episode: number | null;
  watchedAt: string;
  // Date.parse(watchedAt), or 0 when absent/unparseable (sorts last).
  watchedMs: number;
  // watchedAtPrecision when it is one we know ("year" / "month" / "day") and
  // watchedAt parses; null otherwise (exact, or undated). Same rule as
  // src/lib/watchDate.ts readPrecision.
  watchedAtPrecision: "year" | "month" | "day" | null;
  rewatch: boolean;
  tags: string[];
  note: string | null;
  subjectUri: string | null;
  createdAt: string | null;
}

export interface ListItemEpisode {
  season: number;
  episode: number;
  tmdbId: string | null;
}

export interface ListItemRow {
  rkey: string;
  // "list" for at.stim.tv.listItem (shelves and custom lists), "shared" for
  // the shared watchlist's at.stim.tv.watchlistItem.
  kind: "list" | "shared";
  listType: string;
  listUri: string | null;
  creativeWorkType: string;
  tmdbId: string;
  imdbId: string | null;
  title: string | null;
  posterUrl: string | null;
  // Popfeed releaseDate; for a shared entry, its four-digit year.
  releaseDate: string | null;
  addedAt: string;
  addedMs: number;
  episodes: ListItemEpisode[];
  // The user's order key (`position`) when valid (src/lib/ordering.ts), else null.
  position: string | null;
}

export interface ListRow {
  rkey: string;
  listType: string;
  name: string;
  createdAt: string | null;
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function int(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) ? v : null;
}

function precision(v: unknown, watchedAt: unknown): WatchRow["watchedAtPrecision"] {
  if (typeof watchedAt !== "string" || Number.isNaN(Date.parse(watchedAt))) return null;
  return v === "year" || v === "month" || v === "day" ? v : null;
}

function ms(v: unknown): number {
  if (typeof v !== "string") return 0;
  const t = Date.parse(v);
  return Number.isNaN(t) ? 0 : t;
}

/**
 * A at.stim.tv.log record (one play: a TV episode, or a movie). Null for a
 * mediaType other than "movie"/"tv" (the lexicon's mediaType is an open set).
 * Movie rows are still derived (indexes built before tvlog went TV only
 * hold them anyway), but the app is TV only: every query a page reads
 * filters media_type = 'tv' (src/lib/mediaType.ts), as records.ts
 * toWatchRecord does. `subject` is
 * optional: without one the row is identified by tmdbId + mediaType +
 * season/episode like any other.
 */
export function deriveWatch(rkey: string, value: unknown): WatchRow | null {
  if (!rkey || !isObj(value)) return null;
  const mediaType = value.mediaType;
  if (mediaType !== "movie" && mediaType !== "tv") return null;
  const note = str(value.note);
  const subject = isObj(value.subject) ? str(value.subject.uri) : null;
  return {
    rkey,
    tmdbId: value.tmdbId === undefined || value.tmdbId === null ? "" : String(value.tmdbId),
    mediaType,
    season: int(value.season),
    episode: int(value.episode),
    watchedAt: str(value.watchedAt) ?? "",
    watchedMs: ms(value.watchedAt),
    watchedAtPrecision: precision(value.watchedAtPrecision, value.watchedAt),
    rewatch: value.rewatch === true,
    tags: Array.isArray(value.tags)
      ? value.tags.filter((t): t is string => typeof t === "string")
      : [],
    // Same rule as watchIndex: a whitespace-only note is no note.
    note: note && note.trim() ? note : null,
    subjectUri: subject,
    createdAt: str(value.createdAt),
  };
}

function episodesOf(v: unknown): ListItemEpisode[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: ListItemEpisode[] = [];
  for (const e of v) {
    if (!isObj(e)) continue;
    const season = int(e.seasonNumber);
    const episode = int(e.episodeNumber);
    if (season === null || episode === null) continue;
    const key = `${season}-${episode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ season, episode, tmdbId: e.tmdbId == null ? null : String(e.tmdbId) });
  }
  return out;
}

/** An at.stim.tv.listItem record (one show on one list; Popfeed's field names). */
export function deriveListItem(rkey: string, value: unknown): ListItemRow | null {
  if (!rkey || !isObj(value)) return null;
  const ids = isObj(value.identifiers) ? value.identifiers : {};
  // tmdbId, or the legacy tmdbTvSeriesId key (matchesWork honours both).
  const rawId = ids.tmdbId ?? ids.tmdbTvSeriesId;
  return {
    rkey,
    kind: "list",
    listType: str(value.listType) ?? "",
    listUri: str(value.listUri),
    creativeWorkType: str(value.creativeWorkType) ?? "",
    tmdbId: rawId === undefined || rawId === null ? "" : String(rawId),
    imdbId: str(ids.imdbId),
    title: str(value.title),
    posterUrl: str(value.posterUrl),
    releaseDate: str(value.releaseDate),
    addedAt: str(value.addedAt) ?? "",
    addedMs: ms(value.addedAt),
    episodes: episodesOf(value.watchedEpisodes),
    position: orderKeyOf(value.position),
  };
}

/**
 * A at.stim.tv.watchlistItem (shared-watchlist entry, space only). Null for a
 * mediaType other than "movie"/"tv" (an open set in the lexicon).
 */
export function deriveWatchlistItem(rkey: string, value: unknown): ListItemRow | null {
  if (!rkey || !isObj(value)) return null;
  if (value.mediaType !== "movie" && value.mediaType !== "tv") return null;
  const tmdbId = value.tmdbId == null ? "" : String(value.tmdbId);
  return {
    rkey,
    kind: "shared",
    listType: "shared_watchlist",
    listUri: null,
    creativeWorkType: value.mediaType === "movie" ? "movie" : "tv_show",
    tmdbId,
    imdbId: null,
    title: str(value.title),
    posterUrl: str(value.posterUrl),
    releaseDate: str(value.year),
    addedAt: str(value.addedAt) ?? "",
    addedMs: ms(value.addedAt),
    episodes: [],
    position: null,
  };
}

/** An at.stim.tv.list record (the list container). */
export function deriveList(rkey: string, value: unknown): ListRow | null {
  if (!rkey || !isObj(value)) return null;
  return {
    rkey,
    listType: str(value.listType) ?? "",
    name: str(value.name) ?? "",
    createdAt: str(value.createdAt),
  };
}

/**
 * A favorite record of `collection` (src/lib/favorites.ts toFavorite): null
 * for one the app can't use (bad subject, non-TV, a key that doesn't match
 * it, a kind its collection doesn't hold).
 */
export function deriveFavorite(rkey: string, value: unknown, collection: string = FAVORITE): Favorite | null {
  if (!rkey) return null;
  return toFavorite(rkey, value, collection);
}

/**
 * A at.stim.tv.follow record (src/lib/follows.ts toFollow): null for one the
 * app can't use (no plausible subject, a key that isn't the subject's).
 */
export function deriveFollow(rkey: string, value: unknown): Follow | null {
  if (!rkey) return null;
  return toFollow(rkey, value);
}

/**
 * at.stim.tv.settings/self → the tvlog display name it sets (cleaned like
 * anyone else's: src/lib/displayName.ts), or null for none. Any other key
 * is not the account's settings: undefined (nothing derived).
 */
export function deriveSettingsName(rkey: string, value: unknown): string | null | undefined {
  if (rkey !== SETTINGS_KEY) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return cleanDisplayName((value as Record<string, unknown>).displayName);
}

/**
 * A at.stim.tv.rating record (src/lib/ratings.ts toRating): null for one the
 * app can't use (bad subject, a rating outside 1-10, a key that isn't the
 * subject's).
 */
export function deriveRating(rkey: string, value: unknown): Rating | null {
  if (!rkey) return null;
  return toRating(rkey, value);
}
