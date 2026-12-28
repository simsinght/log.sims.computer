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
/** At most this many of them, so the watchlist is never dumped in (bumped shows don't count). */
export const WATCHLIST_ADD_MAX = 4;
/** Next up's first slots: the shows being watched, most recently watched first. */
export const NEXT_UP_WATCHING_FIRST = 3;
/** An upcoming (not yet aired) card is never higher than this place (1-based). */
export const UPCOMING_HIGHEST = 3;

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

/** Where a Next up candidate came from: it decides its place and whether it may be upcoming. */
export type NextUpGroup = "watching" | "bumped" | "add";

/**
 * Next up's candidates, each once, in the order they are looked up:
 *  - "watching": in-progress shows logged within WATCHING_STALE_DAYS, most
 *    recently watched first (recentInProgress), the first
 *    NEXT_UP_WATCHING_FIRST of them first;
 *  - "bumped": watchlist shows the user bumped ("Bump next"), most recently
 *    bumped first (bumpedShows), whatever their dates or the add cap;
 *  - "add": shows put on the watchlist within WATCHLIST_ADD_DAYS (not in the
 *    future), newest add first, a couple more than WATCHLIST_ADD_MAX (the
 *    cap counts cards, and an add with nothing to show makes none); one
 *    logged since it was added is "watching" instead (it is being watched);
 *  - the rest of "watching".
 * A show is in one group: bumped, else add, else watching. The cards'
 * order is arrangeNextUp's.
 */
export function nextUpCandidates<T extends { tmdbId: number }>(
  recent: T[],
  lastWatched: Map<number, number>,
  adds: (T & { addedMs: number })[],
  nowMs: number,
  bumped: T[] = [],
): { item: T; group: NextUpGroup }[] {
  const seen = new Set<number>();
  const first = bumped.filter((b) => !seen.has(b.tmdbId) && seen.add(b.tmdbId));
  const since = watchlistAddsSinceMs(nowMs);
  const picked: T[] = [];
  for (const a of [...adds].sort((x, y) => y.addedMs - x.addedMs || x.tmdbId - y.tmdbId)) {
    if (picked.length >= WATCHLIST_ADD_MAX + 2) break;
    if (a.addedMs < since || a.addedMs > nowMs + DAY_MS || seen.has(a.tmdbId)) continue;
    if ((lastWatched.get(a.tmdbId) ?? 0) > a.addedMs) continue;
    seen.add(a.tmdbId);
    picked.push(a);
  }
  const watching = recent.filter((r) => !seen.has(r.tmdbId) && seen.add(r.tmdbId));
  return [
    ...watching.slice(0, NEXT_UP_WATCHING_FIRST).map((item) => ({ item, group: "watching" as const })),
    ...first.map((item) => ({ item, group: "bumped" as const })),
    ...picked.map((item) => ({ item, group: "add" as const })),
    ...watching.slice(NEXT_UP_WATCHING_FIRST).map((item) => ({ item, group: "watching" as const })),
  ];
}

/** Next up's first places that always go to the most recently watched shows. */
export const NEXT_UP_WATCHING_LEAD = 2;

/**
 * The cards in their places, from the looked-up cards (`found`; "watching"
 * ones most recently watched first, `at` = the person's last action on the
 * show: last watch, add to the watchlist, bump):
 *  1. the NEXT_UP_WATCHING_LEAD most recently watched "watching" cards;
 *  2. the bumped ones, newest bump first (an explicit "put this up");
 *  3. everything else by recency, newest first: the other "watching"
 *     cards (the third guaranteed one included) and at most
 *     WATCHLIST_ADD_MAX "add" cards.
 * Not placed for upcoming cards or cut to the cap yet (finishNextUp).
 */
export function arrangeNextUp<C>(found: { group: NextUpGroup; card: C; at?: number }[]): C[] {
  const of = (g: NextUpGroup) => found.filter((f) => f.group === g);
  const watching = of("watching");
  const rest = [...watching.slice(NEXT_UP_WATCHING_LEAD), ...of("add").slice(0, WATCHLIST_ADD_MAX)]
    .map((f, i) => ({ f, i }))
    .sort((x, y) => (y.f.at ?? 0) - (x.f.at ?? 0) || x.i - y.i)
    .map((x) => x.f);
  return [...watching.slice(0, NEXT_UP_WATCHING_LEAD), ...of("bumped"), ...rest].map((f) => f.card);
}

/**
 * The final list: arrangeNextUp, then placeUpcoming, then the cap of
 * WATCHING_MAX_CARDS, which never cuts one of the NEXT_UP_WATCHING_FIRST
 * guaranteed "watching" cards: one that would fall past it takes the last
 * place.
 */
export function finishNextUp<C>(found: { group: NextUpGroup; card: C; at?: number }[], upcoming: (c: C) => boolean): C[] {
  const placed = placeUpcoming(arrangeNextUp(found), upcoming);
  const out = placed.slice(0, WATCHING_MAX_CARDS);
  const kept = found.filter((f) => f.group === "watching").slice(0, NEXT_UP_WATCHING_FIRST).map((f) => f.card);
  for (const card of kept) {
    if (out.includes(card)) continue;
    const drop = out.map((c, i) => ({ c, i })).reverse().find((x) => !kept.includes(x.c));
    if (!drop) break;
    out.splice(drop.i, 1);
    out.push(card);
  }
  return out;
}

/**
 * Keeps every upcoming (not yet aired) card at UPCOMING_HIGHEST or lower:
 * an upcoming card that would sit higher waits while the next watchable
 * cards move up past it, keeping everyone's order otherwise. With too few
 * watchable cards to fill the places above, it sits as high as it must
 * (no empty places).
 */
export function placeUpcoming<C>(cards: C[], upcoming: (c: C) => boolean): C[] {
  const out: C[] = [];
  const waiting: C[] = [];
  const flush = () => {
    while (waiting.length > 0 && out.length >= UPCOMING_HIGHEST - 1) out.push(waiting.shift() as C);
  };
  for (const c of cards) {
    if (upcoming(c) && out.length < UPCOMING_HIGHEST - 1) waiting.push(c);
    else out.push(c);
    flush();
  }
  return [...out, ...waiting];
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
 * Next up's cards: the candidates (nextUpCandidates) looked up in order,
 * WATCHING_FIRST_WAVE at once, then up to WATCHING_MAX_NEXT_LOOKUPS in all
 * when that left the grid short or found fewer than
 * NEXT_UP_WATCHING_FIRST "watching" cards. Still fewer than that many
 * "watching" cards (the recent shows caught up): the shows started long ago
 * (`pool()`, floorPool, called only then) fill them, most recently watched
 * first, as "watching" cards, so adds and bumped shows come in addition
 * and after them. Placed by arrangeNextUp; then, only when that gives
 * fewer than NEXT_UP_FLOOR, more pool cards appended up to NEXT_UP_FLOOR;
 * every lookup within the same ceiling; then placeUpcoming, then the cap
 * of WATCHING_MAX_CARDS.
 */
export async function pickNextUpCards<T, P, C>(
  candidates: { item: T; group: NextUpGroup }[],
  lookup: (c: { item: T; group: NextUpGroup }) => Promise<C | null>,
  pool: () => P[],
  poolLookup: (item: P) => Promise<C | null>,
  upcoming: (c: C) => boolean = () => false,
  // The person's last action on a candidate's / a pool show's show (ms): its
  // last watch, its add to the watchlist, its bump. Orders from place 3 on.
  recencyOf: (c: { item: T; group: NextUpGroup }) => number = () => 0,
  poolRecency: (item: P) => number = () => 0,
): Promise<C[]> {
  let lookups = 0;
  const found: { group: NextUpGroup; card: C; at: number }[] = [];
  const run = async (slice: { item: T; group: NextUpGroup }[]) => {
    lookups += slice.length;
    const cards = await Promise.all(slice.map(lookup));
    slice.forEach((c, i) => {
      const card = cards[i];
      if (card !== null) found.push({ group: c.group, card, at: recencyOf(c) });
    });
  };
  await run(candidates.slice(0, WATCHING_FIRST_WAVE));
  const watchingFound = () => found.filter((f) => f.group === "watching").length;
  if (arrangeNextUp(found).length < WATCHING_MAX_CARDS || watchingFound() < NEXT_UP_WATCHING_FIRST) {
    await run(candidates.slice(WATCHING_FIRST_WAVE, WATCHING_MAX_NEXT_LOOKUPS));
  }
  // The shows started long ago (floorPool, asked only when needed), looked
  // up as many at once as cards are missing, within the same ceiling.
  let rest: P[] | null = null;
  let at = 0;
  const fromPool = async (missing: () => number, take: (card: C, at: number) => void) => {
    rest ??= pool();
    while (missing() > 0 && at < rest.length && lookups < WATCHING_MAX_NEXT_LOOKUPS) {
      const n = Math.min(missing(), rest.length - at, WATCHING_MAX_NEXT_LOOKUPS - lookups);
      const wave = rest.slice(at, at + n);
      at += n;
      lookups += n;
      const got = await Promise.all(wave.map(poolLookup));
      got.forEach((c, i) => {
        if (c !== null) take(c, poolRecency(wave[i]));
      });
    }
  };
  // The first places are for shows being watched: when the recent ones are
  // caught up (or fewer than NEXT_UP_WATCHING_FIRST), the next most recently
  // watched started shows take them, however long ago, before any add.
  if (watchingFound() < NEXT_UP_WATCHING_FIRST) {
    await fromPool(
      () => NEXT_UP_WATCHING_FIRST - watchingFound(),
      (card, at) => found.push({ group: "watching", card, at }),
    );
  }
  // The floor: more started shows, as "watching" cards (placed by recency).
  if (arrangeNextUp(found).length < NEXT_UP_FLOOR) {
    await fromPool(
      () => NEXT_UP_FLOOR - arrangeNextUp(found).length,
      (card, at) => found.push({ group: "watching", card, at }),
    );
  }
  return finishNextUp(found, upcoming);
}
