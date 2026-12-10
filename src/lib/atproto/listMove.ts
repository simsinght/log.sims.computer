/**
 * Moving a custom list between its homes (public repo, friends space, diary
 * space; src/lib/listHomes.ts), and repairing a move that was cut short.
 * The I/O is a small interface (HomeIO) so scripts/list-visibility-check.ts
 * can drive every step, and fail at every step, with an in-memory fake; the
 * server builds it over the write seam (src/lib/ownLists.ts).
 *
 * The move, in the order that never loses an item and never shows a list
 * twice or wider than the owner chose:
 *
 *   1. read the list and its items in the old home;
 *   2. copy the items to the new home (applyWrites creates, in batches;
 *      items already there from an earlier, cut-short attempt are skipped:
 *      same keys in every home make it idempotent);
 *   3. write the list record in the new home: from here the list exists in
 *      both, and every reader shows it once, in the NARROWER home;
 *   4. verify: the new home holds the list record and every item;
 *   5. delete the list record in the old home (the commit: the list now
 *      lives only in the new one), then its items there.
 *
 * Any failure before 5 undoes the new copy (its list record first, then the
 * items this move wrote) and keeps the old one. A failure during 5 leaves
 * stray items in the old home; so does a crash anywhere. Readers fold strays
 * into the list (one per show) and report them, and repairList finishes the
 * job on the owner's next visit: strays not already in the list's home are
 * copied there first, then deleted; a list record in two homes keeps the
 * narrower one (copying over any item only the wider one has), so an
 * interrupted move to a WIDER home is rolled back and one to a narrower
 * home is finished. Nothing is ever made wider than the owner last had it.
 *
 * Standalone-loadable (relative imports only).
 */
import type { ListHome } from "../listHomes.ts";

export const LIST_COLLECTION = "at.stim.tv.list";
export const LIST_ITEM_COLLECTION = "at.stim.tv.listItem";

/** Records per applyWrites call (the public repo takes 200; spaces are kept smaller). */
export const MOVE_BATCH = 100;

export interface KeyedValue {
  rkey: string;
  value: Record<string, unknown>;
}

export interface HomeIO {
  /** The list record in `home`, or null. */
  getList(home: ListHome, rkey: string): Promise<Record<string, unknown> | null>;
  /** The list's items in `home` (by listUri), every page. */
  items(home: ListHome, listRkey: string): Promise<KeyedValue[]>;
  /** Creates records in `home` in one call (≤ MOVE_BATCH). */
  create(home: ListHome, writes: { collection: string; rkey: string; value: Record<string, unknown> }[]): Promise<void>;
  /** Deletes records in `home` in one call (≤ MOVE_BATCH). */
  remove(home: ListHome, writes: { collection: string; rkey: string }[]): Promise<void>;
}

export interface MoveProgress {
  phase: "copying" | "verifying" | "removing" | "undoing";
  done: number;
  total: number;
}

export class ListMoveError extends Error {
  /** True when the undo also failed: the next visit's repair finishes it. */
  readonly leftover: boolean;
  constructor(message: string, leftover: boolean, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ListMoveError";
    this.leftover = leftover;
  }
}

function chunks<T>(arr: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

export type MoveResult =
  | { status: "moved"; items: number; leftovers: number }
  | { status: "already"; leftovers: number };

/**
 * Moves list `rkey` from `from` to `to` (see the header). Throws
 * ListMoveError when it couldn't (the list stays where it was; `leftover`
 * when the undo was cut short too, which the next repair tidies). Resolves
 * "moved" with how many old-home items couldn't be deleted (0 normally;
 * repairList removes them later).
 */
export async function moveList(
  io: HomeIO,
  opts: { rkey: string; from: ListHome; to: ListHome; batch?: number; onProgress?: (p: MoveProgress) => void },
): Promise<MoveResult> {
  const { rkey, from, to } = opts;
  const batch = opts.batch ?? MOVE_BATCH;
  if (from === to) return { status: "already", leftovers: 0 };
  const progress = (p: MoveProgress) => {
    try {
      opts.onProgress?.(p);
    } catch {
      // progress reporting never fails a move
    }
  };

  const list = await io.getList(from, rkey);
  if (!list) {
    // Already in the new home (a repeat of a finished move): only tidy up.
    if (await io.getList(to, rkey)) {
      return { status: "already", leftovers: await removeItems(io, from, rkey, batch, () => {}) };
    }
    throw new ListMoveError("No such list.", false);
  }

  // 1-2. Copy the items.
  const listExistedThere = (await io.getList(to, rkey)) !== null;
  const written: string[] = [];
  let srcItems: KeyedValue[] = [];
  try {
    srcItems = await io.items(from, rkey);
    const there = new Set((await io.items(to, rkey)).map((r) => r.rkey));
    const todo = srcItems.filter((r) => !there.has(r.rkey));
    const total = srcItems.length + 1;
    let done = srcItems.length - todo.length;
    progress({ phase: "copying", done, total });
    for (const part of chunks(todo, batch)) {
      await io.create(
        to,
        part.map((r) => ({ collection: LIST_ITEM_COLLECTION, rkey: r.rkey, value: r.value })),
      );
      written.push(...part.map((r) => r.rkey));
      done += part.length;
      progress({ phase: "copying", done, total });
    }
    // 3. The list record, last.
    if (!listExistedThere) {
      await io.create(to, [{ collection: LIST_COLLECTION, rkey, value: list }]);
    }
    progress({ phase: "verifying", done: total, total });
    // 4. Verify.
    const [check, checkItems] = await Promise.all([io.getList(to, rkey), io.items(to, rkey)]);
    const have = new Set(checkItems.map((r) => r.rkey));
    const missing = srcItems.filter((r) => !have.has(r.rkey)).length;
    if (!check || missing > 0) {
      throw new Error(`verify failed: list ${check ? "present" : "missing"}, ${missing} items missing`);
    }
  } catch (err) {
    // Undo the new copy; the old one is untouched.
    progress({ phase: "undoing", done: 0, total: written.length + 1 });
    let leftover = false;
    try {
      if (!listExistedThere && (await io.getList(to, rkey))) {
        await io.remove(to, [{ collection: LIST_COLLECTION, rkey }]);
      }
      for (const part of chunks(written, batch)) {
        await io.remove(to, part.map((k) => ({ collection: LIST_ITEM_COLLECTION, rkey: k })));
      }
    } catch {
      leftover = true;
    }
    throw new ListMoveError("Couldn't move the list, so it stays where it was.", leftover, { cause: err });
  }

  // 5. Commit: the old list record goes, then its items.
  progress({ phase: "removing", done: 0, total: srcItems.length + 1 });
  try {
    await io.remove(from, [{ collection: LIST_COLLECTION, rkey }]);
  } catch (err) {
    // Both homes hold the list: readers show it once, in the narrower home,
    // and the repair settles it there. Say so.
    throw new ListMoveError("Couldn't finish moving the list. It will be tidied up on your next visit.", true, {
      cause: err,
    });
  }
  const leftovers = await removeItems(io, from, rkey, batch, (n) =>
    progress({ phase: "removing", done: n + 1, total: srcItems.length + 1 }),
  );
  return { status: "moved", items: srcItems.length, leftovers };
}

/** Deletes every item of `rkey` in `home`; resolves how many are left (a failure part way). */
async function removeItems(
  io: HomeIO,
  home: ListHome,
  rkey: string,
  batch: number,
  onDone: (n: number) => void,
): Promise<number> {
  let items: KeyedValue[];
  try {
    items = await io.items(home, rkey);
  } catch {
    return 1;
  }
  let done = 0;
  for (const part of chunks(items, batch)) {
    try {
      await io.remove(home, part.map((r) => ({ collection: LIST_ITEM_COLLECTION, rkey: r.rkey })));
    } catch {
      return items.length - done;
    }
    done += part.length;
    onDone(done);
  }
  return 0;
}

/**
 * Settles a list left in more than one home (listHomes.resolveHomes's
 * anomaly): the list stays in `home`; every item only another home holds is
 * copied there first, then the other homes' copies (list record, then
 * items) are deleted. Idempotent; a failure part way leaves less to do.
 */
export async function repairList(
  io: HomeIO,
  anomaly: { rkey: string; home: ListHome; extraLists: readonly ListHome[]; strayItems: readonly ListHome[] },
  batch: number = MOVE_BATCH,
): Promise<{ copied: number; removed: number }> {
  const { rkey, home } = anomaly;
  const others = [...new Set([...anomaly.extraLists, ...anomaly.strayItems])].filter((h) => h !== home);
  if (!(await io.getList(home, rkey))) return { copied: 0, removed: 0 };
  let copied = 0;
  let removed = 0;
  const kept = await io.items(home, rkey);
  const have = new Set(kept.map((r) => r.rkey));
  for (const other of others) {
    const theirs = await io.items(other, rkey);
    const missing = theirs.filter((r) => !have.has(r.rkey));
    for (const part of chunks(missing, batch)) {
      await io.create(home, part.map((r) => ({ collection: LIST_ITEM_COLLECTION, rkey: r.rkey, value: r.value })));
      for (const r of part) have.add(r.rkey);
      copied += part.length;
    }
    if (await io.getList(other, rkey)) {
      await io.remove(other, [{ collection: LIST_COLLECTION, rkey }]);
      removed++;
    }
    for (const part of chunks(theirs, batch)) {
      await io.remove(other, part.map((r) => ({ collection: LIST_ITEM_COLLECTION, rkey: r.rkey })));
      removed += part.length;
    }
  }
  return { copied, removed };
}

/** Write points a move of `items` items costs (creates 3, deletes 1, plus the list record each way). */
export function movePoints(items: number): number {
  return (items + 1) * 3 + (items + 1) * 1;
}
