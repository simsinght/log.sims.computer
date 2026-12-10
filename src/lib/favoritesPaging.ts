import type { FavoriteKind } from "@/lib/favorites";

/**
 * The favorites page's paging: each section (Shows / Seasons / Episodes)
 * shows the first `?shows=` / `?seasons=` / `?episodes=` (default
 * FAVORITES_PAGE), and "Show more" adds another FAVORITES_PAGE to its own
 * count only.
 */
export const FAVORITES_PAGE = 60;
const MAX_SHOWN = 6000;

export const PARAM: Record<FavoriteKind, string> = { show: "shows", season: "seasons", episode: "episodes" };

export function favoriteLimits(sp: Record<string, string | string[] | undefined>): Record<FavoriteKind, number> {
  const n = (k: FavoriteKind) => {
    const raw = sp[PARAM[k]];
    const v = Number(Array.isArray(raw) ? raw[0] : raw);
    return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_SHOWN) : FAVORITES_PAGE;
  };
  return { show: n("show"), season: n("season"), episode: n("episode") };
}

/** The href that shows one more page of `kind` (the others kept). */
export function moreHref(base: string, limits: Record<FavoriteKind, number>, kind: FavoriteKind): string {
  const q = new URLSearchParams();
  for (const k of ["show", "season", "episode"] as const) {
    const v = k === kind ? limits[k] + FAVORITES_PAGE : limits[k];
    if (v !== FAVORITES_PAGE) q.set(PARAM[k], String(v));
  }
  return `${base}?${q}`;
}
