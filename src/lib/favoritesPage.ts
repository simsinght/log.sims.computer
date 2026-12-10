/**
 * The favorites page's data (own and other people's), from the per-kind
 * favorites (readers.favoriteSections / person.personFavoriteSections):
 * Shows as given (the owner's order, paged); Seasons and Episodes grouped by
 * show (src/lib/favorites.ts groupFavorites, paged by groups), the shown
 * Episodes groups with each episode's still and title from the cached TMDB
 * season listings (historySeasonEpisodes: `shared`, never a guest's
 * allowance, process-capped; only the seasons on the page; a listing that
 * can't be had in time just means the poster stands in).
 */
import { groupFavorites, type Favorite, type FavoriteKind, type FavoriteGroup } from "@/lib/favorites";
import { historySeasonEpisodes } from "@/lib/historyLookups";
import { tmdbImageUrl } from "@/lib/tmdb";
import { PER_GROUP } from "@/lib/favoritesPaging";
import type { FavoriteSection } from "@/lib/appview/readers";

const STILLS_BUDGET_MS = 2500;

export interface FavoriteRow {
  favorite: Favorite;
  // Episodes: TMDB's episode title and 16:9 still, when known.
  name?: string | null;
  stillUrl?: string | null;
}

export interface FavoriteGroupData extends Omit<FavoriteGroup, "items"> {
  rows: FavoriteRow[];
}

export interface FavoritesPageData {
  totals: Record<FavoriteKind, number>;
  shows: Favorite[];
  groups: Partial<Record<"season" | "episode", { groups: FavoriteGroupData[]; totalGroups: number }>>;
}

/** Everything the page needs for `kind` (the other kinds: totals only). */
export async function favoritesPageData(
  sections: Record<FavoriteKind, FavoriteSection>,
  kind: FavoriteKind,
  limits: Record<FavoriteKind, number>,
  expand: number | null,
): Promise<FavoritesPageData> {
  const totals = { show: sections.show.total, season: sections.season.total, episode: sections.episode.total };
  const out: FavoritesPageData = { totals, shows: sections.show.items, groups: {} };
  if (kind === "show") return out;
  const { groups, totalGroups } = groupFavorites(sections[kind].items, { groups: limits[kind], perGroup: PER_GROUP, expand });
  if (kind === "season") {
    out.groups.season = { totalGroups, groups: groups.map(({ items, ...g }) => ({ ...g, rows: items.map((favorite) => ({ favorite })) })) };
    return out;
  }
  const seasons = new Map<string, Promise<Map<number, { name: string; still: string | null }>>>();
  for (const g of groups) {
    for (const f of g.items) {
      const k = `${f.tmdbId}:${f.season}`;
      if (!seasons.has(k)) {
        seasons.set(
          k,
          historySeasonEpisodes(f.tmdbId, f.season ?? 0)
            .then((eps) => new Map(eps.map((e) => [e.episodeNumber, { name: e.name, still: tmdbImageUrl(e.stillPath, "w300") }])))
            .catch(() => new Map()),
        );
      }
    }
  }
  const known = new Map<string, Map<number, { name: string; still: string | null }>>();
  await Promise.race([
    Promise.all([...seasons].map(async ([k, p]) => known.set(k, await p))),
    new Promise((r) => setTimeout(r, STILLS_BUDGET_MS)),
  ]);
  out.groups.episode = {
    totalGroups,
    groups: groups.map(({ items, ...g }) => ({
      ...g,
      rows: items.map((favorite) => {
        const e = known.get(`${favorite.tmdbId}:${favorite.season}`)?.get(favorite.episode ?? -1);
        return { favorite, name: e?.name ?? null, stillUrl: e?.still ?? null };
      }),
    })),
  };
  return out;
}
