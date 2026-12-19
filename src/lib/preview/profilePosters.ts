/**
 * The posters on a profile's link-preview card: what the profile itself
 * already shows to anyone who opens it, from what tvlog already holds and
 * nothing else (the appview index and the TMDB cache; never their PDS, never
 * a TMDB request).
 *
 * They sit dimmed behind the card's unchanged avatar, name and handle, each
 * drawn once:
 *  - their Favorites row, and nothing else, when any favorite has a poster:
 *    the kind the row shows (shows, else seasons, else episodes;
 *    favoriteRowKind), in the row's order (positioned first, then newest);
 *  - no favorites: their Recently watched (newest first, one per show),
 *    only when the index serves their diary (public repo, ready; the
 *    profile page's own rule, src/lib/social/person.ts fromIndex);
 *  - neither: none (the plain dark card).
 * At most BACKDROP_MAX, the card's slot count. Stable for a given set of
 * favorites (or recent watches), so the card's caches stay valid.
 *
 * An account the index doesn't hold gets no posters: nothing is fetched or
 * indexed for a handle a crawler asks about. Favorites and recent watches
 * are public records; nothing from a space, no notes.
 *
 * Poster URLs: a favorite's stored copy when it is a TMDB image (asked for
 * at POSTER_SIZE), else the show's (a season's own) poster from the TMDB
 * cache. Anything else is dropped (the card only fetches from the
 * allow-listed hosts: ./remoteImage.ts).
 *
 * Sources are passed in (./data.ts wires the real ones), so
 * scripts/profile-preview-check.ts runs it. Relative imports only, pure.
 */

export const POSTER_SIZE = "w342";
/** The backdrop only needs colour: a small poster. */
export const BACKDROP_SIZE = "w185";
// One per backdrop slot (./card.tsx SLOTS), so a full set never repeats.
export const BACKDROP_MAX = 8;
// Rows read past BACKDROP_MAX, for favorites without a usable poster or
// repeating one (episodes of one season share it).
const READ_MAX = 12;

export type PosterKind = "show" | "season" | "episode";

export interface PosterFavorite {
  tmdbId: number;
  season: number | null;
  episode: number | null;
  posterUrl: string | null;
}

interface ShowPosters {
  posterPath: string | null;
  seasons: { seasonNumber: number; posterPath?: string | null }[];
}

export interface ProfilePosterSources {
  store: {
    getAccount(did: string): { routing: string; favoritesIndexedAt: number | null } | null | undefined;
    favoriteCounts(did: string): Record<PosterKind, number>;
    favorites(did: string, opts: { kind: PosterKind; limit: number }): PosterFavorite[];
  };
  /** Whether the index serves this account's diary (public routing, ready). */
  diaryReady: (did: string) => boolean;
  /** Their recently watched seasons, newest first (the profile's row). */
  recentSeasons: (did: string, limit: number) => { tmdbId: number; season: number }[];
  /** Cache-only TMDB read: rejects on a miss. */
  showDetail: (id: number) => Promise<ShowPosters>;
  imageUrl: (path: string | null | undefined, size: string) => string | null;
}

export interface ProfilePosters {
  /** The posters behind the card (./card.tsx), favorites first, at BACKDROP_SIZE. */
  backdrop: string[];
  /** How many of them are favorites, and how many recent watches. */
  favorites: number;
  recent: number;
}

const TMDB_POSTER = /^https:\/\/image\.tmdb\.org\/t\/p\/[a-z0-9]{1,12}\/([A-Za-z0-9_-]{1,64}\.(?:jpg|png))$/;

/** A stored TMDB poster URL at the card's size, or null for anything else. */
export function cardPosterUrl(url: string | null | undefined): string | null {
  const m = url ? TMDB_POSTER.exec(url) : null;
  return m ? `https://image.tmdb.org/t/p/${POSTER_SIZE}/${m[1]}` : null;
}

/** The kind the profile's Favorites row shows (favoriteRowKind, from counts). */
export function rowKind(counts: Record<PosterKind, number>): PosterKind | null {
  if (counts.show > 0) return "show";
  if (counts.season > 0) return "season";
  if (counts.episode > 0) return "episode";
  return null;
}

async function cachedPoster(src: ProfilePosterSources, tmdbId: number, season: number | null): Promise<string | null> {
  try {
    const show = await src.showDetail(tmdbId);
    const own = season === null ? null : show.seasons.find((s) => s.seasonNumber === season)?.posterPath;
    return cardPosterUrl(src.imageUrl(own ?? show.posterPath, POSTER_SIZE));
  } catch {
    return null; // not in the cache: drawn without it
  }
}

/** The first `max` distinct, non-null URLs, in order. */
function firstDistinct(urls: (string | null)[], max = BACKDROP_MAX): string[] {
  const out: string[] = [];
  for (const u of urls) {
    if (u && !out.includes(u)) out.push(u);
    if (out.length >= max) break;
  }
  return out;
}

/** A card poster URL at the backdrop's (smaller) size. */
function backdropSize(url: string): string {
  return url.replace(`/t/p/${POSTER_SIZE}/`, `/t/p/${BACKDROP_SIZE}/`);
}

async function favoritePosters(did: string, src: ProfilePosterSources): Promise<string[]> {
  const kind = rowKind(src.store.favoriteCounts(did));
  if (!kind) return [];
  const favs = src.store.favorites(did, { kind, limit: READ_MAX });
  const urls = await Promise.all(
    favs.map((f) => {
      const stored = cardPosterUrl(f.posterUrl);
      // A season favorite's own poster; an episode's, its show's (as stored).
      return stored ? Promise.resolve(stored) : cachedPoster(src, f.tmdbId, kind === "season" ? f.season : null);
    }),
  );
  return firstDistinct(urls);
}

async function recentPosters(did: string, src: ProfilePosterSources): Promise<string[]> {
  // One per show (the row has a card per season; a backdrop needn't).
  const seen = new Set<number>();
  const recent = src.recentSeasons(did, READ_MAX).filter((r) => !seen.has(r.tmdbId) && seen.add(r.tmdbId));
  const urls = await Promise.all(recent.map((r) => cachedPoster(src, r.tmdbId, r.season)));
  return firstDistinct(urls, BACKDROP_MAX).map(backdropSize);
}

export async function profilePosters(did: string, src: ProfilePosterSources): Promise<ProfilePosters> {
  const none: ProfilePosters = { backdrop: [], favorites: 0, recent: 0 };
  const acct = src.store.getAccount(did);
  if (!acct) return none;

  // Their favorites, and only those, when any has a poster.
  const favs = acct.favoritesIndexedAt != null ? (await favoritePosters(did, src)).map(backdropSize) : [];
  if (favs.length) return { backdrop: favs, favorites: favs.length, recent: 0 };
  // No favorites: what they watched lately (only when the index serves the diary).
  const recent = acct.routing === "public" && src.diaryReady(did) ? await recentPosters(did, src) : [];
  return { backdrop: recent, favorites: 0, recent: recent.length };
}
