/**
 * Favorites: a show, a season or an episode the user marked with the heart.
 * One public record per favorite, in the user's own repo, one collection
 * per kind (December 2026: so "someone's favorite shows" is one small
 * collection to list, whatever number of episodes they love), keyed by its
 * subject so a favorite is idempotent (putRecord) and checking or removing
 * one is a single getRecord / deleteRecord:
 *
 *   show     at.stim.tv.favorite         <tmdbId>                 e.g. 1396
 *   season   at.stim.tv.favoriteSeason   <tmdbId>-s<season>       e.g. 1396-s2  (s0 = specials)
 *   episode  at.stim.tv.favoriteEpisode  <tmdbId>-s<season>e<ep>  e.g. 1396-s1e4
 *
 * Legacy: before the split, seasons and episodes were also written to
 * at.stim.tv.favorite (same keys, season/episode fields set). Readers still
 * take such a record as its kind (toFavorite, the key decides), a removal
 * deletes it too, and a one-time per-account move copies it to its new
 * collection and deletes the old one (src/lib/atproto/favorites.ts
 * migrateLegacyFavorites). Where both exist, the new collection's wins.
 *
 * Every character is in the record-key grammar ([A-Za-z0-9._~:-], 1-512).
 * An episode without a season is not a subject. The collection is TV only
 * by name, so the record has no mediaType; a value other than "tv" written by
 * someone else makes the record unreadable here (tvlog is TV only).
 *
 * Order: the user can reorder their favorite SHOWS (src/lib/ordering.ts).
 * A show record may carry `position`, a fractional order key
 * (src/lib/fractionalIndex.ts); shows with one come first, ascending, then
 * the rest newest first (byOrder). A position that isn't a valid key
 * (someone else's garbage) counts as none. Seasons and episodes have no
 * manual order: they are shown grouped by show (groupFavorites).
 *
 * Only relative, import-free-at-runtime modules: the appview's derive step,
 * the API route and scripts/favorites-check.ts all load this, the last under
 * Node's strip-types.
 */
import { orderKeyOf } from "./fractionalIndex.ts";
import { byPosition } from "./ordering.ts";

/** Favorite SHOWS (and, legacy, seasons/episodes written before the split). */
export const FAVORITE_COLLECTION = "at.stim.tv.favorite";
export const FAVORITE_SEASON_COLLECTION = "at.stim.tv.favoriteSeason";
export const FAVORITE_EPISODE_COLLECTION = "at.stim.tv.favoriteEpisode";
/** Every favorites collection, shows first. */
export const FAVORITE_COLLECTIONS = [FAVORITE_COLLECTION, FAVORITE_SEASON_COLLECTION, FAVORITE_EPISODE_COLLECTION] as const;

export function isFavoriteCollection(c: string): boolean {
  return (FAVORITE_COLLECTIONS as readonly string[]).includes(c);
}

export interface FavoriteSubject {
  tmdbId: number;
  // null: a show favorite.
  season: number | null;
  // null: a show or season favorite. Never set without season.
  episode: number | null;
}

export interface Favorite extends FavoriteSubject {
  rkey: string;
  // The collection the record is in (a legacy season/episode favorite: at.stim.tv.favorite).
  collection: string;
  title: string | null;
  posterUrl: string | null;
  createdAt: string;
  // Date.parse(createdAt), 0 when unparseable.
  createdMs: number;
  // The user's order key (record field `position`), null when unordered.
  position: string | null;
}

// TMDB ids and season/episode numbers are small positive integers; the same
// bound as the routes' parseRouteInt (nine digits).
const MAX_NUMBER = 999_999_999;

function isCount(v: unknown, min: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= MAX_NUMBER;
}

/** Which of the three a favorite is (the favorites page's sections; each has its own order). */
export type FavoriteKind = "show" | "season" | "episode";

export const FAVORITE_KINDS: readonly FavoriteKind[] = ["show", "season", "episode"];

export function favoriteKind(s: FavoriteSubject): FavoriteKind {
  return s.season === null ? "show" : s.episode === null ? "season" : "episode";
}

/** Where a favorite of this kind is written. */
export function favoriteCollection(kind: FavoriteKind): string {
  return kind === "show" ? FAVORITE_COLLECTION : kind === "season" ? FAVORITE_SEASON_COLLECTION : FAVORITE_EPISODE_COLLECTION;
}

/** A favorite in a legacy place: a season/episode in at.stim.tv.favorite. */
export function isLegacyFavorite(f: Favorite): boolean {
  return f.collection === FAVORITE_COLLECTION && f.season !== null;
}

/** The record key for a subject (see the header); also the key pages use in sets and maps. */
export function favoriteRkey(s: FavoriteSubject): string {
  if (s.season === null) return String(s.tmdbId);
  if (s.episode === null) return `${s.tmdbId}-s${s.season}`;
  return `${s.tmdbId}-s${s.season}e${s.episode}`;
}

const RKEY = /^([1-9]\d{0,8})(?:-s(0|[1-9]\d{0,8})(?:e(0|[1-9]\d{0,8}))?)?$/;

/** The subject a record key names, or null when it isn't one of ours. */
export function parseFavoriteRkey(rkey: string): FavoriteSubject | null {
  const m = RKEY.exec(rkey);
  if (!m) return null;
  return {
    tmdbId: Number(m[1]),
    season: m[2] === undefined ? null : Number(m[2]),
    episode: m[3] === undefined ? null : Number(m[3]),
  };
}

export type SubjectResult =
  | { ok: true; subject: FavoriteSubject }
  | { ok: false; error: string };

function toNumber(raw: unknown): number | null | "invalid" {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw === "number") return raw;
  if (typeof raw === "string" && /^(0|[1-9]\d{0,8})$/.test(raw)) return Number(raw);
  return "invalid";
}

/**
 * Validates a subject from an API request (JSON numbers or query-string
 * digits). `mediaType`, when sent, must be "tv": a movie can't be a favorite.
 */
export function parseSubject(input: {
  tmdbId?: unknown;
  season?: unknown;
  episode?: unknown;
  mediaType?: unknown;
}): SubjectResult {
  if (input.mediaType !== undefined && input.mediaType !== null && input.mediaType !== "tv") {
    return { ok: false, error: "Only TV shows can be favorites" };
  }
  const tmdbId = toNumber(input.tmdbId);
  if (tmdbId === null || tmdbId === "invalid" || !isCount(tmdbId, 1)) {
    return { ok: false, error: "Invalid tmdbId" };
  }
  const season = toNumber(input.season);
  if (season === "invalid" || (season !== null && !isCount(season, 0))) {
    return { ok: false, error: "Invalid season" };
  }
  const episode = toNumber(input.episode);
  if (episode === "invalid" || (episode !== null && !isCount(episode, 0))) {
    return { ok: false, error: "Invalid episode" };
  }
  if (episode !== null && season === null) {
    return { ok: false, error: "An episode needs a season" };
  }
  return { ok: true, subject: { tmdbId, season, episode } };
}

/** The record the app writes (title and poster are display copies). */
export function buildFavoriteRecord(
  s: FavoriteSubject,
  meta: { title?: string | null; posterUrl?: string | null; position?: string | null },
  now: Date = new Date(),
): Record<string, unknown> {
  const title = meta.title?.trim().slice(0, 300);
  const posterUrl = meta.posterUrl && /^https:\/\//.test(meta.posterUrl) ? meta.posterUrl : null;
  return {
    $type: favoriteCollection(favoriteKind(s)),
    tmdbId: String(s.tmdbId),
    ...(s.season !== null ? { season: s.season } : {}),
    ...(s.episode !== null ? { episode: s.episode } : {}),
    ...(title ? { title } : {}),
    ...(posterUrl ? { posterUrl } : {}),
    ...(meta.position ? { position: meta.position } : {}),
    createdAt: now.toISOString(),
  };
}

/**
 * A stored record as a Favorite, or null when it isn't a usable one: not an
 * object, no valid tmdbId, an episode without a season, a mediaType other
 * than "tv", or a record key that doesn't match its fields (the app finds a
 * favorite by key, so a mismatched one could never be removed here).
 */
export function toFavorite(rkey: string, value: unknown, collection: string = FAVORITE_COLLECTION): Favorite | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.mediaType !== undefined && v.mediaType !== "tv") return null;
  const parsed = parseSubject({
    tmdbId: typeof v.tmdbId === "string" || typeof v.tmdbId === "number" ? v.tmdbId : undefined,
    season: v.season,
    episode: v.episode,
  });
  if (!parsed.ok) return null;
  // Strings in the record's integer fields aren't integers.
  if (v.season !== undefined && typeof v.season !== "number") return null;
  if (v.episode !== undefined && typeof v.episode !== "number") return null;
  if (favoriteRkey(parsed.subject) !== rkey) return null;
  // The new collections hold only their own kind; at.stim.tv.favorite holds
  // shows, and (legacy) any kind.
  const kind = favoriteKind(parsed.subject);
  if (collection !== FAVORITE_COLLECTION && favoriteCollection(kind) !== collection) return null;
  const createdAt = typeof v.createdAt === "string" ? v.createdAt : "";
  const t = Date.parse(createdAt);
  return {
    ...parsed.subject,
    rkey,
    collection,
    title: typeof v.title === "string" && v.title.trim() ? v.title : null,
    posterUrl: typeof v.posterUrl === "string" && /^https:\/\//.test(v.posterUrl) ? v.posterUrl : null,
    createdAt,
    createdMs: Number.isNaN(t) ? 0 : t,
    // Only shows have a manual order; seasons and episodes are grouped by
    // show (groupFavorites), so a position on one is ignored.
    position: kind === "show" ? orderKeyOf(v.position) : null,
  };
}

/** Newest first; ties by key so the order is stable. */
export function byNewest(a: Favorite, b: Favorite): number {
  return b.createdMs - a.createdMs || (a.rkey < b.rkey ? -1 : a.rkey > b.rkey ? 1 : 0);
}

/**
 * The order favorites are shown in everywhere: the user's ordered ones
 * first (ascending position; ties newest first, then key), then the rest
 * newest first. With no positions at all this is byNewest.
 */
export const byOrder: (a: Favorite, b: Favorite) => number = byPosition((f: Favorite) => f.position, byNewest);

/**
 * One favorite per subject: where a legacy record and its moved copy both
 * exist (mid-migration), the new collection's.
 */
export function dedupeFavorites<T extends { favorite: Favorite } | Favorite>(xs: readonly T[]): T[] {
  const fav = (x: T): Favorite => ("favorite" in x ? x.favorite : x) as Favorite;
  const by = new Map<string, T>();
  for (const x of xs) {
    const prev = by.get(fav(x).rkey);
    if (!prev || (isLegacyFavorite(fav(prev)) && !isLegacyFavorite(fav(x)))) by.set(fav(x).rkey, x);
  }
  return [...by.values()];
}

/** One show's favorites of one kind (the favorites page's Seasons / Episodes views). */
export interface FavoriteGroup {
  tmdbId: number;
  title: string | null;
  // The newest favorite in the group (groups are ordered by it).
  latestMs: number;
  total: number;
  // Season/episode order; the first `perGroup` unless expanded.
  items: Favorite[];
}

/**
 * Season or episode favorites grouped by show (pure): groups newest first
 * (by their most recently favorited item; ties by show id), each group's
 * items in season / episode order. Bounded for a page: the first `groups`
 * groups, each cut to `perGroup` items unless it is `expand` (a show id).
 */
export function groupFavorites(
  all: readonly Favorite[],
  opts: { groups: number; perGroup: number; expand?: number | null },
): { groups: FavoriteGroup[]; totalGroups: number } {
  const by = new Map<number, Favorite[]>();
  for (const f of all) {
    let arr = by.get(f.tmdbId);
    if (!arr) by.set(f.tmdbId, (arr = []));
    arr.push(f);
  }
  const groups = [...by.entries()].map(([tmdbId, items]) => {
    const sorted = [...items].sort(
      (a, b) => (a.season ?? -1) - (b.season ?? -1) || (a.episode ?? -1) - (b.episode ?? -1),
    );
    return {
      tmdbId,
      title: items.find((f) => f.title)?.title ?? null,
      latestMs: Math.max(...items.map((f) => f.createdMs)),
      total: items.length,
      items: sorted,
    };
  });
  groups.sort((a, b) => b.latestMs - a.latestMs || a.tmdbId - b.tmdbId);
  return {
    totalGroups: groups.length,
    groups: groups
      .slice(0, opts.groups)
      .map((g) => (g.tmdbId === opts.expand ? g : { ...g, items: g.items.slice(0, opts.perGroup) })),
  };
}

/** The favorites of one show, as keys (show, its seasons, its episodes). */
export function showFavoriteKeys(all: readonly Favorite[], tmdbId: number): string[] {
  return all.filter((f) => f.tmdbId === tmdbId).map((f) => f.rkey);
}

/** The episode numbers in `season` among one show's favorite keys. */
export function favoriteEpisodes(keys: readonly string[], season: number): number[] {
  return keys.flatMap((k) => {
    const s = parseFavoriteRkey(k);
    return s && s.season === season && s.episode !== null ? [s.episode] : [];
  });
}

/**
 * Which kind a profile's Favorites row shows: shows when there are any,
 * else seasons, else episodes (the favorites page's default view); null
 * with none at all. The row is never an empty section (ProfileRows.tsx
 * FavoritesSection).
 */
export function favoriteRowKind(favorites: readonly Favorite[]): FavoriteKind | null {
  for (const k of FAVORITE_KINDS) if (favorites.some((f) => favoriteKind(f) === k)) return k;
  return null;
}
