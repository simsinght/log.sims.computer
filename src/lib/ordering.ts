/**
 * User-controlled order for favorites and custom-list items: the sort rule
 * every reader applies, and the move planner the order routes run
 * (POST /api/favorite/order, POST /api/lists/<rkey>/order).
 *
 * The model. An item may carry `position`, a fractional order key
 * (./fractionalIndex.ts). Items WITH a position come first, ascending (ties
 * by the collection's own order: newest first, then key); items WITHOUT one
 * follow in the collection's usual order (favorites newest first, list
 * items newest add first). Nothing changes for anyone until they reorder,
 * and a new favorite or list item (no position) appears at the top of the
 * unordered tail, below everything the user placed.
 *
 * Because positioned items always sort first, the current order is a
 * positioned PREFIX of length P followed by the unpositioned tail.
 *
 * Moving one item to index t (of the order without it), planMove:
 *
 *  1. t <= P (into or at the end of the ordered prefix, or the very top):
 *     ONE write, the moved item's new key between its new neighbours'
 *     (between(prefix[t-1], prefix[t]); an open end at the top or at the
 *     prefix's end).
 *  2. t > P (among the unordered tail): the tail items above the drop point
 *     (indices P..t-1) and the moved item get keys, in their current order,
 *     after the prefix's last key: t - P + 1 writes in ONE batched
 *     applyWrites. Their visible order doesn't change, so a retry after a
 *     partial failure is harmless (it recomputes from the new state).
 *     Bounded: at most MAX_WRITES_PER_MOVE records, so t may be at most
 *     P + MAX_WRITES_PER_MOVE - 1 (maxDropIndex). Clients clamp a drag to
 *     that; the server refuses beyond it ("too-far"). "Move to top" is
 *     always one write.
 *  3. When the new key would pass the length cap (the same gap split
 *     dozens of times) or the neighbours' keys are unusable (equal keys
 *     from another client), the neighbourhood around t is re-spread: the
 *     smallest window (≤ MAX_WRITES_PER_MOVE items) whose outer neighbours
 *     leave room gets fresh, evenly spread keys in one batch.
 *
 * Neighbours: the client sends the key it dropped the item after (`after`,
 * its new upper neighbour; absent = the top) and before (`before`). The
 * server anchors on `after` in the CURRENT order (re-read at request time):
 * the item lands right after it, wherever it is now; if `after` is gone it
 * lands right before `before`; if both are gone the move is refused
 * ("stale"). The response carries the resulting order so the client can
 * resync.
 *
 * Pure, no runtime imports beyond ./fractionalIndex.ts (scripts load it
 * with Node's type stripping).
 */
import { BadKeyRange, KeyTooLong, MAX_KEY_LENGTH, between, nBetween } from "./fractionalIndex.ts";

/** Most records one move may write (first-reorder batches and re-spreads). */
export const MAX_WRITES_PER_MOVE = 50;

/**
 * A comparator: positioned items first, ascending by position (ties by
 * `fallback`), then unpositioned ones by `fallback`.
 */
export function byPosition<T>(pos: (t: T) => string | null, fallback: (a: T, b: T) => number): (a: T, b: T) => number {
  return (a, b) => {
    const pa = pos(a);
    const pb = pos(b);
    if (pa !== null && pb !== null) return pa < pb ? -1 : pa > pb ? 1 : fallback(a, b);
    if (pa !== null) return -1;
    if (pb !== null) return 1;
    return fallback(a, b);
  };
}

/** One item of a collection in its current (sorted) order. */
export interface OrderEntry {
  key: string;
  position: string | null;
}

/** The furthest index (in the order without the moved item) a drop may reach. */
export function maxDropIndex(positionedCount: number): number {
  return positionedCount + MAX_WRITES_PER_MOVE - 1;
}

/** How many leading entries are positioned (the prefix). */
export function positionedCount(order: readonly OrderEntry[]): number {
  let n = 0;
  while (n < order.length && order[n].position !== null) n++;
  return n;
}

export interface MoveRequest {
  key: string;
  after?: string | null;
  before?: string | null;
}

export type MovePlan =
  | {
      ok: true;
      // Records to write: each gets this position (nothing else changes).
      writes: { key: string; position: string }[];
      // The resulting order, keys top to bottom.
      order: string[];
      // Where the item landed (index in the full new order).
      index: number;
      // The neighbours sent were not adjacent any more; placed by `after`/`before` anchoring.
      recomputed: boolean;
      // The batch re-spread a neighbourhood (case 3).
      respread: boolean;
    }
  | { ok: false; reason: "missing" | "stale" | "too-far" | "no-room" };

/**
 * Plans moving `req.key` in `current` (the collection's current order, as
 * readers sort it). Pure; see the header for the rules.
 */
export function planMove(current: readonly OrderEntry[], req: MoveRequest, maxLength = MAX_KEY_LENGTH): MovePlan {
  const from = current.findIndex((e) => e.key === req.key);
  if (from < 0) return { ok: false, reason: "missing" };
  const moved = current[from];
  const rest = current.filter((_, i) => i !== from);

  let t: number;
  const after = req.after ?? null;
  const before = req.before ?? null;
  if (after !== null) {
    const i = rest.findIndex((e) => e.key === after);
    if (i >= 0) t = i + 1;
    else {
      const j = before !== null ? rest.findIndex((e) => e.key === before) : -1;
      if (j < 0) return { ok: false, reason: "stale" };
      t = j;
    }
  } else {
    t = 0;
  }
  const recomputed =
    (after !== null && rest[t - 1]?.key !== after) || (before !== null && rest[t]?.key !== before);

  const newOrder = [...rest.slice(0, t), moved, ...rest.slice(t)].map((e) => e.key);
  // Dropped where it already was: nothing to write.
  if (t === from) return { ok: true, writes: [], order: newOrder, index: t, recomputed, respread: false };

  // Positions are a prefix of the order (readers sort them first); a
  // malformed input that isn't is handled by treating only the prefix as ordered.
  const P = positionedCount(rest);

  if (t > P) {
    if (t > maxDropIndex(P)) return { ok: false, reason: "too-far" };
    const lastKey = P > 0 ? rest[P - 1].position : null;
    const targets = [...rest.slice(P, t).map((e) => e.key), moved.key];
    let keys: string[];
    try {
      keys = nBetween(lastKey, null, targets.length, maxLength);
    } catch {
      // The prefix's last key is at the cap: re-key the batch together
      // with the end of the prefix.
      return respread([...rest.slice(0, t), moved], P, t, moved.key, newOrder, t, recomputed, maxLength);
    }
    return {
      ok: true,
      writes: targets.map((key, i) => ({ key, position: keys[i] })),
      order: newOrder,
      index: t,
      recomputed,
      respread: false,
    };
  }

  const left = t > 0 ? rest[t - 1].position : null;
  const right = t < P ? rest[t].position : null;
  try {
    const position = between(left, right, maxLength);
    return { ok: true, writes: [{ key: moved.key, position }], order: newOrder, index: t, recomputed, respread: false };
  } catch (err) {
    if (!(err instanceof KeyTooLong) && !(err instanceof BadKeyRange)) throw err;
    return respread([...rest.slice(0, t), moved, ...rest.slice(t, P)], t, t, moved.key, newOrder, t, recomputed, maxLength);
  }
}

/**
 * Case 3 (and case 2 when the prefix's last key is at the cap): `seq` is
 * the positioned prefix with the moved item in place (plus, for case 2, the
 * tail items above it). Every index in [lo, hi] must get a key; the
 * smallest window around them (at most MAX_WRITES_PER_MOVE items) whose
 * outer neighbours leave room gets fresh, evenly spread keys. A window
 * reaching both ends always has room, so this only fails when the needed
 * window is longer than the write bound.
 */
function respread(
  seq: readonly OrderEntry[],
  lo: number,
  hi: number,
  movedKey: string,
  newOrder: string[],
  index: number,
  recomputed: boolean,
  maxLength: number,
): MovePlan {
  // New keys stay well under the cap so the next moves nearby don't
  // re-spread again at once.
  const roomy = Math.max(8, Math.floor(maxLength / 2));
  const minSize = hi - lo + 1;
  for (let size = minSize; size <= Math.min(MAX_WRITES_PER_MOVE, seq.length); size++) {
    // Windows [s, s + size) covering [lo, hi], most centred first.
    const starts: number[] = [];
    for (let s = Math.max(0, hi - size + 1); s <= Math.min(lo, seq.length - size); s++) starts.push(s);
    const mid = (lo + hi) / 2;
    starts.sort((a, b) => Math.abs(a + (size - 1) / 2 - mid) - Math.abs(b + (size - 1) / 2 - mid));
    for (const s of starts) {
      const e = s + size;
      const left = s > 0 ? seq[s - 1].position : null;
      const right = e < seq.length ? seq[e].position : null;
      let keys: string[];
      try {
        keys = nBetween(left, right, size, roomy);
      } catch {
        continue; // no room between these neighbours: a wider window
      }
      const writes = seq
        .slice(s, e)
        .map((x, i) => ({ key: x.key, position: keys[i], old: x.position }))
        .filter((w) => w.key === movedKey || w.old !== w.position)
        .map(({ key, position }) => ({ key, position }));
      return { ok: true, writes, order: newOrder, index, recomputed, respread: true };
    }
  }
  return { ok: false, reason: "no-room" };
}

/** Applies a plan's writes to entries (for optimistic clients and checks). */
export function applyPlan<T extends OrderEntry>(entries: readonly T[], plan: Extract<MovePlan, { ok: true }>): T[] {
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const pos = new Map(plan.writes.map((w) => [w.key, w.position]));
  return plan.order.map((k) => {
    const e = byKey.get(k)!;
    return pos.has(k) ? { ...e, position: pos.get(k)! } : e;
  });
}
