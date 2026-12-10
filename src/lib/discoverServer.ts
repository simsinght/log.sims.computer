/**
 * The home's Discover row, wired (the pure rules are in ./discover.ts):
 * the viewer's own index (logs, lists, favorites), the network index (what
 * people they follow logged or favorited), and cached TMDB data (show
 * details, per-show recommendations, the weekly trending list).
 *
 * Cost: local SQL, plus at most RECENT_SHOWS show details, FRIEND_LOOKUPS
 * show details and SEEDS recommendation lists, all fetched `shared` (never a
 * guest's lookup allowance) and almost always cached (show details are the
 * ones the viewer's own history and Activity pages read; recommendations
 * are kept 3 days). Every lookup is bounded by DISCOVER_BUDGET_MS from the
 * start of the composition: whatever isn't there by then is left out of
 * this row and keeps loading into the cache for next time. The composed row
 * is cached per viewer for an hour, keyed by the UTC day and a stamp of the
 * viewer's own data (store.discoverFingerprint), so their own log,
 * watchlist, list, favorite and dismiss writes recompute it.
 *
 * Guests (the non-friend tier), viewers with no logs, and accounts whose
 * index can't answer (not backfilled, private-space diary) get the
 * trending row as before: no lookups beyond the shared trending list.
 */
import { getStore, readyStore } from "@/lib/appview/service";
import type { RecordRouting } from "@/lib/atproto/routing";
import { friendName } from "@/lib/friends/feed";
import { addMsSince, count } from "@/lib/metrics/counters";
import { singleton } from "@/lib/singleton";
import { tierFor } from "@/lib/tiers/server";
import { getRecommendationsShared, getShowDetailShared, type ShowDetail } from "@/lib/tmdb";
import { ttlCache } from "@/lib/ttlCache";
import {
  DISCOVER_EXCLUDE_LISTS,
  DISCOVER_MAX,
  TRENDING_ONLY_MAX,
  by,
  bySeasonUrgency,
  composeDiscover,
  dailySeed,
  dayKey,
  friendsReason,
  mergeRecommendations,
  newSeasonSignal,
  pickDiscover,
  posterUrlFor,
  rankFriendShows,
  seasonReason,
  seededRandom,
  type DiscoverItem,
  type RecommendedShow,
  type SeasonSignal,
  type TrendingShow,
} from "@/lib/discover";

/** How long the personal part may take (from data already cached). */
export const DISCOVER_BUDGET_MS = 400;
/** Source 1 considers only this many of the viewer's most recently watched shows. */
export const RECENT_SHOWS = 40;
/** Source 2: logs and favorites by followed people within this window. */
const FRIENDS_WINDOW_MS = 60 * 86_400_000;
/** Source 2: show details looked up for at most this many candidates. */
const FRIEND_LOOKUPS = 16;
/** Source 3: seeds (favorites first, then the most-watched recent shows). */
const SEEDS = 6;
const FAVORITE_SEEDS = 3;
/** Seeds rotate daily among this many favorites / most-watched shows. */
const SEED_POOL = 10;
/** Source 3: at most this many shows recommended by one seed alone. */
const PER_SEED = 3;
/** A composed row is reused this long (unless the viewer's data or the day changes). */
const ROW_TTL_MS = 60 * 60_000;
/** A row composed with lookups still warming is recomputed after this. */
const PARTIAL_TTL_MS = 60_000;

interface Cached {
  day: string;
  fingerprint: string;
  items: DiscoverItem[];
}

const rows = singleton("__tvlogDiscoverRows", () => ttlCache<string, Cached>({ ttlMs: ROW_TTL_MS, max: 1000 }));

export interface DiscoverContext {
  did: string;
  handle?: string | null;
  routing?: RecordRouting;
  // What the home's watching read saw the viewer has (logged or shelved;
  // either path), and the shows on its Next up grid.
  known: number[];
  onGrid: number[];
  // The shared trending list, already bounded by the home's wait.
  trending: Promise<TrendingShow[]>;
  now?: number;
}

/** For the dev check script: what was composed and how. */
export interface DiscoverResult {
  items: DiscoverItem[];
  mode: "guest" | "no-index" | "no-history" | "cached" | "composed" | "partial";
  lookups: { asked: number; missed: number };
  ms: number;
}

/** The viewer's Discover row (never throws; worst case the trending row). */
export async function discoverRowFor(ctx: DiscoverContext): Promise<DiscoverItem[]> {
  return (await discoverRowDetailed(ctx)).items;
}

export async function discoverRowDetailed(ctx: DiscoverContext): Promise<DiscoverResult> {
  const t0 = performance.now();
  const now = ctx.now ?? Date.now();
  const store = getStore();
  let dismissed: number[] = [];
  try {
    dismissed = store?.discoverDismissed(ctx.did) ?? [];
  } catch {
    // The row still shows; a dismissal may reappear until the store answers.
  }
  const trendingOnly = async (mode: DiscoverResult["mode"]): Promise<DiscoverResult> => {
    count("discover.trendingOnly");
    const items = pickDiscover(await ctx.trending, [...ctx.known, ...dismissed], TRENDING_ONLY_MAX).map(
      (t): DiscoverItem => ({ ...t, source: "trending", reason: null }),
    );
    return { items, mode, lookups: { asked: 0, missed: 0 }, ms: performance.now() - t0 };
  };

  if (tierFor(ctx.did, ctx.handle) !== "friend") return trendingOnly("guest");
  const own = store ? readyStore(ctx.did, ctx.routing) : null;
  const day = dayKey(now);
  const cached = rows.peek(ctx.did);
  // Serve-time filters: the grid and the watching read can be newer than the row.
  const serve = (items: DiscoverItem[]) => {
    const known = new Set(ctx.known);
    const grid = new Set(ctx.onGrid);
    const gone = new Set(dismissed);
    return items.filter(
      (i) => !gone.has(i.tmdbId) && !grid.has(i.tmdbId) && (i.source === "season" || !known.has(i.tmdbId)),
    );
  };
  if (!own) {
    // Index busy (a write just landed) or unavailable: the last row, else trending.
    if (cached && cached.day === day) return { items: serve(cached.items), mode: "cached", lookups: { asked: 0, missed: 0 }, ms: performance.now() - t0 };
    return trendingOnly("no-index");
  }

  try {
    const fingerprint = own.discoverFingerprint(ctx.did);
    const fresh = rows.get(ctx.did, now);
    if (fresh && fresh.day === day && fresh.fingerprint === fingerprint) {
      count("discover.cached");
      return { items: serve(fresh.items), mode: "cached", lookups: { asked: 0, missed: 0 }, ms: performance.now() - t0 };
    }
    const viewer = own.discoverViewer(ctx.did, RECENT_SHOWS);
    if (viewer.logged.length === 0) return trendingOnly("no-history");

    const composed = await compose(ctx, viewer, dismissed, day, now);
    const partial = composed.missed > 0;
    rows.set(ctx.did, { day, fingerprint, items: composed.items }, partial ? PARTIAL_TTL_MS : ROW_TTL_MS);
    count(partial ? "discover.partial" : "discover.composed");
    addMsSince("discover.ms", t0);
    return {
      items: serve(composed.items),
      mode: partial ? "partial" : "composed",
      lookups: { asked: composed.asked, missed: composed.missed },
      ms: performance.now() - t0,
    };
  } catch (err) {
    console.warn("[discover] personal row failed; trending instead", { error: (err as Error)?.name ?? "unknown" });
    return trendingOnly("no-index");
  }
}

type ViewerData = ReturnType<NonNullable<ReturnType<typeof getStore>>["discoverViewer"]>;

async function compose(
  ctx: DiscoverContext,
  viewer: ViewerData,
  dismissed: number[],
  day: string,
  now: number,
): Promise<{ items: DiscoverItem[]; asked: number; missed: number }> {
  const deadline = Date.now() + DISCOVER_BUDGET_MS;
  const store = getStore();
  const seed = dailySeed(ctx.did, day);
  const rand = seededRandom(seed ^ 0x5eed);
  let asked = 0;
  let missed = 0;
  const MISS = Symbol("miss");
  const lookup = <T,>(p: () => Promise<T>): Promise<T | null> => {
    asked++;
    return by<T | typeof MISS | null>(
      p().catch(() => null),
      deadline,
      MISS,
    ).then((v) => {
      if (v === MISS) {
        missed++;
        return null;
      }
      return v as T | null;
    });
  };
  const detail = (id: number) => lookup<ShowDetail>(() => getShowDetailShared(id));

  const exclude = new Set<number>([
    ...viewer.logged,
    ...viewer.watchlist,
    ...(DISCOVER_EXCLUDE_LISTS ? viewer.listed : []),
    ...ctx.known,
  ]);
  const gone = new Set(dismissed);

  // Seeds: up to FAVORITE_SEEDS favorites (rotating daily through the first
  // SEED_POOL), then the recent shows with the most episodes logged.
  const rotate = <T,>(xs: T[], n: number) =>
    xs
      .slice(0, SEED_POOL)
      .map((x) => ({ x, k: rand() }))
      .sort((a, b) => a.k - b.k)
      .slice(0, n)
      .map((e) => e.x);
  const favSeeds = rotate(viewer.favorites, FAVORITE_SEEDS).map((f) => f.tmdbId);
  const mostWatched = [...viewer.recent]
    .filter((r) => !favSeeds.includes(r.tmdbId))
    .map((r) => ({ id: r.tmdbId, n: [...r.watched.values()].reduce((a, b) => a + b, 0) }))
    .filter((r) => r.n > 0)
    .sort((a, b) => b.n - a.n);
  const seeds = [...favSeeds, ...rotate(mostWatched, SEEDS - favSeeds.length).map((r) => r.id)];

  // Friends' candidates (local SQL), before any lookup.
  const friendRows = store?.friendShowRows(ctx.did, now - FRIENDS_WINDOW_MS, 500) ?? [];
  const friendShows = rankFriendShows(friendRows)
    .filter((f) => !exclude.has(f.tmdbId) && !gone.has(f.tmdbId))
    .slice(0, FRIEND_LOOKUPS);

  // Every lookup at once, all bounded by the same deadline.
  const recentDetails = Promise.all(viewer.recent.map((r) => detail(r.tmdbId)));
  const friendDetails = Promise.all(friendShows.map((f) => detail(f.tmdbId)));
  const recLists = Promise.all(seeds.map((id) => lookup<RecommendedShow[]>(() => getRecommendationsShared(id))));
  const seedTitles = new Map(viewer.favorites.map((f) => [f.tmdbId, f.title ?? ""]));

  // 1. New seasons of shows the viewer watches.
  const onGrid = new Set(ctx.onGrid);
  const season: { item: DiscoverItem; signal: SeasonSignal }[] = [];
  const details = await recentDetails;
  viewer.recent.forEach((r, i) => {
    const d = details[i];
    if (!d) return;
    if (d.title && !seedTitles.get(d.tmdbId)) seedTitles.set(d.tmdbId, d.title);
    if (onGrid.has(r.tmdbId) || gone.has(r.tmdbId) || d.adult || !d.posterPath || !d.title) return;
    const signal = newSeasonSignal(d, r.watched, day);
    if (!signal) return;
    season.push({
      signal,
      item: { tmdbId: r.tmdbId, title: d.title, year: d.year, posterUrl: posterUrlFor(d.posterPath), source: "season", reason: seasonReason(signal) },
    });
  });
  season.sort(bySeasonUrgency);

  // 2. From people you follow.
  const fds = await friendDetails;
  const names = store?.networkProfiles([...new Set(friendShows.flatMap((f) => f.people.slice(0, 1)))]) ?? new Map();
  const friends: DiscoverItem[] = [];
  friendShows.forEach((f, i) => {
    const d = fds[i];
    if (!d || d.adult || !d.posterPath || !d.title) return;
    friends.push({
      tmdbId: f.tmdbId,
      title: d.title,
      year: d.year,
      posterUrl: posterUrlFor(d.posterPath),
      source: "friends",
      reason: friendsReason(f.people, (did) => friendName(names.get(did))),
    });
  });

  // 3. More like what you watch. A seed with no known title still counts;
  // it just can't be named.
  const lists = await recLists;
  const merged = mergeRecommendations(
    seeds
      .map((id, i) => ({ seedId: id, seedTitle: seedTitles.get(id) ?? "", shows: lists[i] ?? [] }))
      .filter((l) => l.shows.length > 0),
  );
  // At most PER_SEED titles named after one seed, so one show's list can't
  // fill the source.
  const perSeed = new Map<string, number>();
  const similar: DiscoverItem[] = merged
    .filter((m) => !exclude.has(m.tmdbId) && !gone.has(m.tmdbId))
    .filter((m) => {
      if (m.because.length > 1) return true;
      const seed = m.because[0] ?? "";
      const n = (perSeed.get(seed) ?? 0) + 1;
      perSeed.set(seed, n);
      return n <= PER_SEED;
    })
    .map((m) => ({
      tmdbId: m.tmdbId,
      title: m.title,
      year: m.year,
      posterUrl: m.posterUrl,
      source: "similar",
      // "Like Severance": "Because Severance" truncates to "Because Se…" in
      // an 82px caption.
      reason: m.because.find(Boolean) ? `Like ${m.because.find(Boolean)}` : null,
    }));

  // 4. Trending (already bounded by the home's own wait).
  const trending = await ctx.trending;
  const items = composeDiscover({
    season: season.map((s) => s.item),
    friends,
    similar,
    trending,
    exclude,
    dismissed,
    seed,
    max: DISCOVER_MAX,
  });
  return { items, asked, missed };
}

/** The x on a Discover card: hidden for good; the viewer's row is recomputed. */
export function dismissDiscover(did: string, tmdbId: number): boolean {
  const store = getStore();
  if (!store || !Number.isInteger(tmdbId) || tmdbId <= 0) return false;
  store.dismissDiscover(did, tmdbId, Date.now());
  rows.delete(did);
  count("discover.dismissed");
  return true;
}

/** Tests / the dev check: drop a viewer's composed row. */
export function forgetDiscoverRow(did: string): void {
  rows.delete(did);
}
