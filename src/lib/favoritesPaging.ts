import type { FavoriteKind } from "@/lib/favorites";

/**
 * The favorites page's paging, per kind: Shows shows the first `?shows=`
 * favorites (default SHOWS_PAGE); Seasons and Episodes show the first
 * `?seasons=` / `?episodes=` show GROUPS (default GROUPS_PAGE), each group
 * cut to PER_GROUP items unless it is `?all=<tmdbId>` ("Show all N"). "Show
 * more" adds one page to that kind's count only.
 */
export const SHOWS_PAGE = 60;
export const GROUPS_PAGE = 20;
export const PER_GROUP = 12;
const MAX_SHOWN = 6000;

export const PARAM: Record<FavoriteKind, string> = { show: "shows", season: "seasons", episode: "episodes" };

function pageOf(kind: FavoriteKind): number {
  return kind === "show" ? SHOWS_PAGE : GROUPS_PAGE;
}

const one = (raw: string | string[] | undefined) => (Array.isArray(raw) ? raw[0] : raw);

export function favoriteLimits(sp: Record<string, string | string[] | undefined>): Record<FavoriteKind, number> {
  const n = (k: FavoriteKind) => {
    const v = Number(one(sp[PARAM[k]]));
    return Number.isInteger(v) && v > 0 ? Math.min(v, MAX_SHOWN) : pageOf(k);
  };
  return { show: n("show"), season: n("season"), episode: n("episode") };
}

/** `?kind=` (the page's switch): the kind asked for, or null. */
export function kindParam(sp: Record<string, string | string[] | undefined>): FavoriteKind | null {
  const v = one(sp.kind);
  return v === "shows" ? "show" : v === "seasons" ? "season" : v === "episodes" ? "episode" : null;
}

/** `?all=` : the show whose group is shown whole, or null. */
export function expandParam(sp: Record<string, string | string[] | undefined>): number | null {
  const v = Number(one(sp.all));
  return Number.isInteger(v) && v > 0 ? v : null;
}

/** The page's query: the shown kind, each kind's count (defaults left out), `more` adds a page to that kind, `all` expands one group. */
export function favoritesQuery(
  kind: FavoriteKind,
  limits: Record<FavoriteKind, number>,
  more: FavoriteKind | null = null,
  all: number | null = null,
): string {
  const q = new URLSearchParams({ kind: PARAM[kind] });
  for (const k of ["show", "season", "episode"] as const) {
    const v = k === more ? limits[k] + pageOf(k) : limits[k];
    if (v !== pageOf(k)) q.set(PARAM[k], String(v));
  }
  if (all !== null) q.set("all", String(all));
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
