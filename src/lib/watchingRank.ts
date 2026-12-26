// The home Watching grid's selection rule, pure (no TMDB, no PDS, no "@/"
// imports) so scripts/watching-check.ts can run it with a stubbed next-episode
// lookup. src/lib/watching.ts feeds it real inputs and the real lookup.
//
// The grid is "what you've been watching lately", not "every show you have
// progress in": people abandon shows all the time, and a Trakt import puts
// years of them in the currently-watching list (all with one addedAt). So:
//  - only shows with a DATED watch in the last WATCHING_STALE_DAYS count;
//    undated and coarse (month/year) logs never make a show recent, and there
//    is no filler from addedAt;
//  - ranked by that true last watch (a whole-history per-show query on the
//    index, not a window of recent logs a binge could fill);
//  - next episodes are computed for the first WATCHING_FIRST_WAVE of them and,
//    only if caught-up shows left fewer than WATCHING_MAX_CARDS, for the rest
//    up to WATCHING_MAX_NEXT_LOOKUPS — so TMDB work is bounded however big the
//    list gets;
//  - at most WATCHING_MAX_CARDS cards. The owner's call: ten is "prob too
//    much" for a phone home screen; eight is two screens of cards.

// Relative: this module takes no "@/" imports.
import { isTvMediaType } from "./mediaType.ts";

/** Most cards the home shows. */
export const WATCHING_MAX_CARDS = 8;
/** Next-episode lookups made up front (in parallel): a little over the cap,
 * so a couple of caught-up shows don't leave the grid short. */
export const WATCHING_FIRST_WAVE = 10;
/** Hard ceiling on next-episode lookups per render (the second wave makes up
 * the difference only when the first left the grid short). */
export const WATCHING_MAX_NEXT_LOOKUPS = 16;
/** A show whose newest dated watch is older than this has been put down. */
export const WATCHING_STALE_DAYS = 180;

/** Watchlist adds this recent bubble into Next up (by the listItem's addedAt). */
export const WATCHLIST_ADD_DAYS = 30;
/** At most this many of them, so the watchlist is never dumped in. */
export const WATCHLIST_ADD_MAX = 3;
/** Shows logged within this many days always come before watchlist adds. */
export const NEXT_UP_FRESH_DAYS = 7;

const DAY_MS = 86_400_000;

/** The oldest last-watch instant (ms) that still counts as recent at `nowMs`. */
export function watchingCutoffMs(nowMs: number): number {
  return nowMs - WATCHING_STALE_DAYS * DAY_MS;
}

/** Coarse watchedAt precisions (a later lexicon field) that never count as a dated watch. */
const COARSE = new Set(["month", "year"]);

/**
 * Newest dated watch per TV show (ms), from diary records' values: undated
 * (no/unparseable watchedAt) and coarse-precision records are skipped. For
 * the PDS path, which can only read a window of the diary.
 */
export function lastDatedTvWatches(
  values: Record<string, unknown>[],
): Map<number, number> {
  const out = new Map<number, number>();
  for (const v of values) {
    if (!isTvMediaType(v.mediaType)) continue;
    if (typeof v.watchedAtPrecision === "string" && COARSE.has(v.watchedAtPrecision)) continue;
    const id = Number(v.tmdbId);
    if (!Number.isInteger(id) || id <= 0) continue;
    const ms = typeof v.watchedAt === "string" ? Date.parse(v.watchedAt) : NaN;
    if (!Number.isFinite(ms) || ms <= 0) continue;
    if (ms > (out.get(id) ?? 0)) out.set(id, ms);
  }
  return out;
}

/**
 * The in-progress items worth a card, most recently watched first: those
 * with a dated last watch at or after the cutoff. Ties by tmdbId.
 */
export function recentInProgress<T extends { tmdbId: number }>(
  items: T[],
  lastWatched: Map<number, number>,
  nowMs: number,
): T[] {
  const cutoff = watchingCutoffMs(nowMs);
  const seen = new Set<number>();
  const out: { item: T; ms: number }[] = [];
  for (const item of items) {
    const ms = lastWatched.get(item.tmdbId);
    if (ms === undefined || ms < cutoff || seen.has(item.tmdbId)) continue;
    seen.add(item.tmdbId);
    out.push({ item, ms });
  }
  return out
    .sort((a, b) => b.ms - a.ms || a.item.tmdbId - b.item.tmdbId)
    .map((x) => x.item);
}

/**
 * The cards: next episodes for the recent shows in order, caught-up ones
 * (lookup → null) dropped, cut to WATCHING_MAX_CARDS, with at most
 * WATCHING_MAX_NEXT_LOOKUPS lookups.
 */
export async function pickWatchingCards<T, C>(
  recent: T[],
  lookup: (item: T) => Promise<C | null>,
): Promise<C[]> {
  const first = await Promise.all(recent.slice(0, WATCHING_FIRST_WAVE).map(lookup));
  let cards = first.filter((c): c is NonNullable<typeof c> => c !== null) as C[];
  if (cards.length < WATCHING_MAX_CARDS) {
    const rest = await Promise.all(
      recent.slice(WATCHING_FIRST_WAVE, WATCHING_MAX_NEXT_LOOKUPS).map(lookup),
    );
    cards = cards.concat(rest.filter((c): c is NonNullable<typeof c> => c !== null) as C[]);
  }
  return cards.slice(0, WATCHING_MAX_CARDS);
}

/** The oldest watchlist addedAt (ms) that still bubbles up at `nowMs`. */
export function watchlistAddsSinceMs(nowMs: number): number {
  return nowMs - WATCHLIST_ADD_DAYS * DAY_MS;
}

/**
 * The watchlist shows the user bumped ("Bump next": the shelf item's
 * nextUpBumpedAt, read as `nextUpBumpedMs`), most recently bumped first,
 * each once, from any of `lists` (the in-progress items and the watchlist
 * adds: a bumped show is in one or both). No recency rule: a bump is a
 * deliberate ask, however long ago the show was watched or added.
 */
export function bumpedShows<T extends { tmdbId: number; nextUpBumpedMs?: number }>(...lists: T[][]): T[] {
  const by = new Map<number, T>();
  for (const xs of lists) {
    for (const x of xs) {
      if (x.nextUpBumpedMs === undefined || by.has(x.tmdbId)) continue;
      by.set(x.tmdbId, x);
    }
  }
  return [...by.values()].sort((a, b) => (b.nextUpBumpedMs ?? 0) - (a.nextUpBumpedMs ?? 0) || a.tmdbId - b.tmdbId);
}

/**
 * Next up's candidates in order, each once:
 *  0. watchlist shows the user bumped ("Bump next"), most recently bumped
 *     first (bumpedShows), whatever their last watch or add date; a show
 *     never watched starts at S1E1, like a watchlist add;
 *  1. in-progress shows logged within NEXT_UP_FRESH_DAYS (most recent first);
 *  2. shows added to the watchlist within WATCHLIST_ADD_DAYS, newest add
 *     first, at most WATCHLIST_ADD_MAX (whether watched before or not);
 *  3. the other in-progress shows (logged within WATCHING_STALE_DAYS).
 * `recent` is recentInProgress's result; `adds` the watchlist adds (any
 * order); `bumped` bumpedShows' result. A show both recently logged and
 * recently added is a (1); a bumped show is a (0) only; one in (2) is not
 * repeated in (3). Once a watchlist show is logged, it is a (1) by the
 * normal rule (the log drops the bump). A bumped show whose next episode
 * hasn't aired makes no card (the lookup answers null), as any other.
 */
export function nextUpCandidates<T extends { tmdbId: number }>(
  recent: T[],
  lastWatched: Map<number, number>,
  adds: (T & { addedMs: number })[],
  nowMs: number,
  bumped: T[] = [],
): { item: T; fromWatchlist: boolean }[] {
  const freshCut = nowMs - NEXT_UP_FRESH_DAYS * DAY_MS;
  const first = bumped.filter((b, i) => bumped.findIndex((x) => x.tmdbId === b.tmdbId) === i);
  const taken = new Set(first.map((b) => b.tmdbId));
  const fresh = recent.filter((r) => !taken.has(r.tmdbId) && (lastWatched.get(r.tmdbId) ?? 0) >= freshCut);
  for (const r of fresh) taken.add(r.tmdbId);
  const since = watchlistAddsSinceMs(nowMs);
  const picked: T[] = [];
  for (const a of [...adds].sort((x, y) => y.addedMs - x.addedMs || x.tmdbId - y.tmdbId)) {
    if (picked.length >= WATCHLIST_ADD_MAX) break;
    if (a.addedMs < since || a.addedMs > nowMs + DAY_MS || taken.has(a.tmdbId)) continue;
    taken.add(a.tmdbId);
    picked.push(a);
  }
  const older = recent.filter((r) => !taken.has(r.tmdbId));
  return [
    ...first.map((item) => ({ item, fromWatchlist: true })),
    ...fresh.map((item) => ({ item, fromWatchlist: false })),
    ...picked.map((item) => ({ item, fromWatchlist: true })),
    ...older.map((item) => ({ item, fromWatchlist: false })),
  ];
}

/** Next up never shows fewer than this many cards while there are shows to fill it. */
export const NEXT_UP_FLOOR = 4;

/**
 * Next up's inputs without the shows the user took out of it ("Remove from
 * Next up": the shelf item's nextUpHiddenAt, read as `nextUpHidden`). Applied
 * before everything above, so a removed show is never a card, a watchlist
 * bump or floor padding, and the floor pads from what is left.
 */
export function shownInNextUp<T extends { nextUpHidden?: boolean }>(items: T[]): T[] {
  return items.filter((i) => !i.nextUpHidden);
}

/**
 * The floor's pool: shows started but not finished (at least one watched
 * episode), however long ago, most recently watched first (shows with no
 * known dated watch last, in the order given). `taken` are the shows the
 * normal rules already considered (listed, or looked up and caught up).
 */
export function floorPool<T extends { tmdbId: number; watchedEpisodes: unknown[] }>(
  items: T[],
  lastWatched: Map<number, number>,
  taken: Set<number>,
): T[] {
  const seen = new Set(taken);
  const out: { item: T; ms: number; i: number }[] = [];
  items.forEach((item, i) => {
    if (item.watchedEpisodes.length === 0 || seen.has(item.tmdbId)) return;
    seen.add(item.tmdbId);
    out.push({ item, ms: lastWatched.get(item.tmdbId) ?? -1, i });
  });
  return out.sort((a, b) => b.ms - a.ms || a.i - b.i).map((x) => x.item);
}

/**
 * Next up's cards: pickWatchingCards over the candidates, then, only when
 * that gives fewer than NEXT_UP_FLOOR, cards from `pool()` (floorPool, called
 * only then) appended until there are NEXT_UP_FLOOR, never past the cap and
 * never reordering the cards above. A pool show is looked up only while a
 * card is still missing (as many at once as are missing), and all lookups
 * together stay within WATCHING_MAX_NEXT_LOOKUPS.
 */
export async function pickNextUpCards<T, P, C>(
  candidates: T[],
  lookup: (item: T) => Promise<C | null>,
  pool: () => P[],
  poolLookup: (item: P) => Promise<C | null>,
): Promise<C[]> {
  let lookups = 0;
  const cards = await pickWatchingCards(candidates, (item) => {
    lookups++;
    return lookup(item);
  });
  if (cards.length >= NEXT_UP_FLOOR) return cards;
  const rest = pool();
  let at = 0;
  while (cards.length < NEXT_UP_FLOOR && at < rest.length && lookups < WATCHING_MAX_NEXT_LOOKUPS) {
    const n = Math.min(NEXT_UP_FLOOR - cards.length, rest.length - at, WATCHING_MAX_NEXT_LOOKUPS - lookups);
    const wave = rest.slice(at, at + n);
    at += n;
    lookups += n;
    for (const c of await Promise.all(wave.map(poolLookup))) if (c !== null) cards.push(c);
  }
  return cards.slice(0, WATCHING_MAX_CARDS);
}
