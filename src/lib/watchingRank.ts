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
