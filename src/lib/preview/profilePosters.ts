/**
 * The posters on a profile's link-preview card: what the profile itself
 * already shows to anyone who opens it, from what tvlog already holds and
 * nothing else (the appview index and the TMDB cache; never their PDS, never
 * a TMDB request).
 *
 *  1. Their Favorites row: the kind the row shows (shows, else seasons, else
 *     episodes; favoriteRowKind), in the row's order (positioned first, then
 *     newest), the first POSTER_MAX with a poster. Stable for a given set of
 *     favorites, so the card's caches stay valid.
 *  2. None of those: their Recently watched row (newest first, one per show),
 *     only when the index serves their diary (public repo, ready), the same
 *     rule as the profile page (src/lib/social/person.ts fromIndex).
 *  3. Neither: no posters (the card is avatar, name and handle).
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

export const POSTER_MAX = 5;
export const POSTER_SIZE = "w342";
// Rows read past POSTER_MAX, for favorites without a usable poster or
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
  posters: string[];
  source: "favorites" | "recent" | "none";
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

/** The first POSTER_MAX distinct, non-null URLs, in order. */
function firstDistinct(urls: (string | null)[]): string[] {
  const out: string[] = [];
  for (const u of urls) {
    if (u && !out.includes(u)) out.push(u);
    if (out.length >= POSTER_MAX) break;
  }
  return out;
}

export async function profilePosters(did: string, src: ProfilePosterSources): Promise<ProfilePosters> {
  const acct = src.store.getAccount(did);
  if (!acct) return { posters: [], source: "none" };

  if (acct.favoritesIndexedAt != null) {
    const kind = rowKind(src.store.favoriteCounts(did));
    if (kind) {
      const favs = src.store.favorites(did, { kind, limit: READ_MAX });
      const urls = await Promise.all(
        favs.map((f) => {
          const stored = cardPosterUrl(f.posterUrl);
          // A season favorite's own poster; an episode's, its show's (as stored).
          return stored ? Promise.resolve(stored) : cachedPoster(src, f.tmdbId, kind === "season" ? f.season : null);
        }),
      );
      const posters = firstDistinct(urls);
      if (posters.length) return { posters, source: "favorites" };
    }
  }

  if (acct.routing === "public" && src.diaryReady(did)) {
    // One poster per show (the row has a card per season; a preview needn't).
    const seen = new Set<number>();
    const recent = src.recentSeasons(did, READ_MAX).filter((r) => !seen.has(r.tmdbId) && seen.add(r.tmdbId));
    const posters = firstDistinct(await Promise.all(recent.map((r) => cachedPoster(src, r.tmdbId, r.season))));
    if (posters.length) return { posters, source: "recent" };
  }
  return { posters: [], source: "none" };
}
