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

/** `?kind=` (the page's switch): the kind asked for, or null. */
export function kindParam(sp: Record<string, string | string[] | undefined>): FavoriteKind | null {
  const raw = sp.kind;
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v === "shows" ? "show" : v === "seasons" ? "season" : v === "episodes" ? "episode" : null;
}

/** The page's query: the shown kind and each section's count (defaults left out); `more` adds a page to that kind. */
export function favoritesQuery(
  kind: FavoriteKind,
  limits: Record<FavoriteKind, number>,
  more: FavoriteKind | null = null,
): string {
  const q = new URLSearchParams({ kind: PARAM[kind] });
  for (const k of ["show", "season", "episode"] as const) {
    const v = k === more ? limits[k] + FAVORITES_PAGE : limits[k];
    if (v !== FAVORITES_PAGE) q.set(PARAM[k], String(v));
  }
  return q.toString();
}

/**
 * The kinds the switch offers (those with favorites), in /history's order
 * (Episodes, Seasons, Shows), and the one shown: `asked` when offered, else
 * Shows when there are any, else the first with favorites (shows, seasons,
 * episodes).
 */
export function kindsOf(
  totals: Record<FavoriteKind, number>,
  asked: FavoriteKind | null,
): { offered: FavoriteKind[]; shown: FavoriteKind } {
  const offered = (["episode", "season", "show"] as const).filter((k) => totals[k] > 0);
  const fallback = (["show", "season", "episode"] as const).find((k) => totals[k] > 0) ?? "show";
  return { offered, shown: asked && offered.includes(asked) ? asked : fallback };
}
