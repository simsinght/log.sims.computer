/**
 * Reordering on the PDS: one move of a favorite (within its kind) or of a
 * show on a custom list (in whichever home the list lives). The plan is
 * src/lib/ordering.ts planMove over the collection's CURRENT order, re-read
 * here, so a client's stale neighbours are re-anchored rather than trusted,
 * and the server computes every position (a client never sends one).
 *
 * Writes: the planned records, each rewritten with only `position` changed
 * (everything else the record holds, another client's fields included, is
 * kept): one putRecord for a single write, else ONE applyWrites of updates
 * (≤ MAX_WRITES_PER_MOVE). Both go through the write seam (budget,
 * metrics, write-through to the appview for the public repo).
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, applyWrites, putRecord, type BatchWrite, type WriteDestination } from "./write.ts";
import { listFavoriteRecords } from "./favorites.ts";
import { favoriteCollection, favoriteKind, parseFavoriteRkey, type FavoriteKind } from "../favorites.ts";
import { applyPlan, planMove, positionedCount, type MovePlan, type MoveRequest, type OrderEntry } from "../ordering.ts";

/** A refusal the order routes answer with its status. */
export class OrderError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "OrderError";
    this.status = status;
  }
}

const REFUSAL: Record<Exclude<MovePlan, { ok: true }>["reason"], [string, number]> = {
  missing: ["That isn't here any more. Refresh and try again.", 404],
  stale: ["This changed somewhere else. Refresh and try again.", 409],
  "too-far": ["Move it a little higher first, or use Move to top.", 409],
  "no-room": ["Couldn't place it there. Try another spot.", 409],
};

export interface OrderSource {
  entries: OrderEntry[];
  value(key: string): Record<string, unknown> | null;
  // The collection the key's record is in (a legacy favorite may sit in
  // at.stim.tv.favorite); absent: the call's collection.
  collectionOf?(key: string): string;
}

export interface MoveResult {
  order: string[];
  written: number;
  recomputed: boolean;
  // How many leading items of `order` are now positioned (the client's drop bound).
  positioned: number;
}

/** Plans and writes one move (the shared half of both routes). */
export async function writeMove(
  agent: Agent,
  dest: WriteDestination,
  did: string,
  collection: string,
  source: OrderSource,
  req: MoveRequest,
  rkeyOf: (key: string) => string = (k) => k,
): Promise<MoveResult & { writes: { rkey: string; collection: string; value: Record<string, unknown> }[] }> {
  const plan = planMove(source.entries, req);
  if (!plan.ok) {
    const [msg, status] = REFUSAL[plan.reason];
    throw new OrderError(msg, status);
  }
  const writes = plan.writes.map((w) => {
    const value = source.value(w.key);
    if (!value) throw new OrderError(REFUSAL.missing[0], 404);
    return {
      rkey: rkeyOf(w.key),
      collection: source.collectionOf?.(w.key) ?? collection,
      value: { ...value, position: w.position },
    };
  });
  if (writes.length === 1) {
    const w = writes[0];
    await putRecord(agent, dest, { repo: did, collection: w.collection, rkey: w.rkey, record: w.value, validate: false });
  } else if (writes.length > 1) {
    const batch: BatchWrite[] = writes.map((w) => ({ op: "update", collection: w.collection, rkey: w.rkey, value: w.value }));
    await applyWrites(agent, dest, { repo: did, writes: batch, validate: false });
  }
  return {
    order: plan.order,
    written: writes.length,
    recomputed: plan.recomputed,
    positioned: positionedCount(applyPlan(source.entries, plan)),
    writes,
  };
}

/** A favorite key from a request, or null. */
export function favoriteKey(raw: unknown): string | null {
  return typeof raw === "string" && parseFavoriteRkey(raw) ? raw : null;
}

/**
 * The account's favorites of `kind` in display order, with their record
 * values: from the appview index when it holds the account's favorites
 * (`indexed`), else a PDS walk.
 */
export async function favoriteSource(
  agent: Agent,
  did: string,
  kind: FavoriteKind,
  indexed: OrderSource | null,
): Promise<OrderSource> {
  if (indexed) return indexed;
  const all = await listFavoriteRecords(agent, did, [kind]);
  const by = new Map(all.map((r) => [r.favorite.rkey, r]));
  return {
    entries: all.map((r) => ({ key: r.favorite.rkey, position: r.favorite.position })),
    value: (k) => by.get(k)?.value ?? null,
    collectionOf: (k) => by.get(k)?.favorite.collection ?? favoriteCollection(kind),
  };
}

/** Moves one favorite SHOW (the only kind with a manual order; favorites always live in the public repo). */
export async function moveFavorite(
  agent: Agent,
  did: string,
  req: MoveRequest,
  indexed: (kind: FavoriteKind) => OrderSource | null,
): Promise<MoveResult & { kind: FavoriteKind }> {
  const subject = parseFavoriteRkey(req.key);
  if (!subject) throw new OrderError("Invalid key", 400);
  const kind = favoriteKind(subject);
  // Only shows have a manual order (seasons and episodes are grouped by show).
  if (kind !== "show") throw new OrderError("Only favorite shows can be reordered.", 400);
  const source = await favoriteSource(agent, did, kind, indexed(kind));
  const r = await writeMove(agent, PUBLIC_REPO, did, favoriteCollection(kind), source, req);
  return { order: r.order, written: r.written, recomputed: r.recomputed, positioned: r.positioned, kind };
}
