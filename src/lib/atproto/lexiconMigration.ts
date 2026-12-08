/**
 * One-time move of an account's diary to the current lexicon names
 * (renamed on 2026-12-01). The diary record is now at.stim.tv.log; it was
 * computer.sims.log.watch before the rename and, briefly, at.stim.tv.watch
 * (the first cut of the rename). Records under either old name are brought
 * across. The app reads and writes only the current names.
 *
 *   - Public-repo diary: every record in either old collection is re-written
 *     as at.stim.tv.log under the SAME rkey and the old copies deleted, all in
 *     one applyWrites call (one atomic repo commit, so an old record only goes
 *     once the new one exists). An rkey present in both old collections gets
 *     one create and both deletes, in the same batch. An rkey already in
 *     at.stim.tv.log just gets its old copies deleted. Re-running is safe:
 *     nothing old left means nothing to do.
 *   - Diary space: nothing to do, completes at once without a PDS call. The
 *     only space data under the old names lived on the spaces ALPHA, and the
 *     move to the spaces public beta (Dec 2026) drops every alpha space,
 *     member list and space record — there is nothing left to carry across.
 *     Accounts that start on the beta only ever write at.stim.tv.log. See
 *     docs/lexicons.md ("Spaces beta").
 *
 * Write budget (./writeBudget): the move is bulk work and must leave the
 * account room to log. Before each batch it asks for the bulk allowance and
 * sizes the batch to fit; when the allowance is spent (writing more would
 * dip into the reserve kept for interactive writes), or the server refuses a
 * batch (429), it stops with status "paused" and the time it may go on. It
 * never sleeps: the appview (src/lib/appview/service.ts) runs it detached
 * from sign-in and tries again on a request after that time. What was moved
 * stays moved; the next run carries on from what is left.
 *
 * Standalone-loadable (relative .ts imports, no @/ alias) so
 * scripts/lexicon-migration-check.ts can drive it with a fake agent.
 */
import type { Agent } from "@atproto/api";
import {
  PUBLIC_REPO,
  applyWrites,
  listRecords,
  type BatchWrite,
  type WriteDestination,
} from "./write.ts";
import { rkeyFromUri } from "./writeObserver.ts";
import { POINTS, bulkAllowance, now as budgetNow, rateLimitResetAt } from "./writeBudget.ts";

// The name the appview records completion under (one row per account). A
// new name (the record became at.stim.tv.log), so accounts that completed the
// first cut run again.
export const LEXICON_MIGRATION = "2026-12-01 computer.sims.log / at.stim.tv.watch -> at.stim.tv.log";

export const OLD_WATCH = "computer.sims.log.watch";
// The diary record's name in the first cut of the rename (acefd3b).
export const INTERIM_WATCH = "at.stim.tv.watch";
export const OLD_WATCHLIST_ITEM = "computer.sims.log.watchlistItem";
// Duplicated from records.ts (it can't load standalone);
// scripts/lexicon-migration-check.ts asserts they stay equal.
export const NEW_WATCH = "at.stim.tv.log";
export const NEW_WATCHLIST_ITEM = "at.stim.tv.watchlistItem";

// Old collection -> new collection, for purging the appview's old rows.
export const RENAMED_COLLECTIONS: Record<string, string> = {
  [OLD_WATCH]: NEW_WATCH,
  [INTERIM_WATCH]: NEW_WATCH,
  [OLD_WATCHLIST_ITEM]: NEW_WATCHLIST_ITEM,
};

// applyWrites accepts up to 200 operations per request.
const MAX_OPS = 200;
// Matches the importer's / backfill's ceiling: 50,000 records.
const MAX_PAGES = 500;

export interface OldRecord {
  rkey: string;
  value: Record<string, unknown>;
}

export interface Source {
  collection: string;
  records: OldRecord[];
}

export function renamedValue(
  value: Record<string, unknown>,
  type: string,
): Record<string, unknown> {
  return { ...value, $type: type };
}

// rkey -> the value to carry over (from the first source that has it) and
// every source collection holding it. Sources go most-recent name first.
function byRkey(sources: Source[]): Map<string, { value: Record<string, unknown>; from: string[] }> {
  const out = new Map<string, { value: Record<string, unknown>; from: string[] }>();
  for (const s of sources) {
    for (const r of s.records) {
      const e = out.get(r.rkey);
      if (e) e.from.push(s.collection);
      else out.set(r.rkey, { value: r.value, from: [s.collection] });
    }
  }
  return out;
}

/**
 * Pure: one group per rkey — a create (unless the new collection already has
 * that rkey) plus a delete per source collection holding it. A group is never
 * split across batches, so every delete commits with its create.
 */
export function moveGroups(sources: Source[], existingNew: ReadonlySet<string>): BatchWrite[][] {
  const groups: BatchWrite[][] = [];
  for (const [rkey, { value, from }] of byRkey(sources)) {
    const group: BatchWrite[] = [];
    if (!existingNew.has(rkey)) {
      group.push({ op: "create", collection: NEW_WATCH, rkey, value: renamedValue(value, NEW_WATCH) });
    }
    for (const collection of from) group.push({ op: "delete", collection, rkey });
    groups.push(group);
  }
  return groups;
}

/** A batch's cost against the write budget. */
export function batchPoints(writes: BatchWrite[]): number {
  return writes.reduce((n, w) => n + (w.op === "create" ? POINTS.create : POINTS.delete), 0);
}

/**
 * Pure: whole groups from `groups[start]` on, up to `maxOps` operations and
 * `maxPoints` points (at least one group whatever its cost, so a caller that
 * checked the first group fits always progresses). Returns the batch and the
 * index after it.
 */
export function takeBatch(
  groups: BatchWrite[][],
  start: number,
  maxOps = MAX_OPS,
  maxPoints = Infinity,
): { batch: BatchWrite[]; next: number } {
  const batch: BatchWrite[] = [];
  let points = 0;
  let i = start;
  for (; i < groups.length; i++) {
    const g = groups[i];
    const p = batchPoints(g);
    if (batch.length > 0 && (batch.length + g.length > maxOps || points + p > maxPoints)) break;
    batch.push(...g);
    points += p;
  }
  return { batch, next: i };
}

/** Pure: the applyWrites batches that move `sources` (no budget limit). */
export function planPublicMove(
  sources: Source[],
  existingNew: ReadonlySet<string>,
  maxOps = MAX_OPS,
): BatchWrite[][] {
  const groups = moveGroups(sources, existingNew);
  const batches: BatchWrite[][] = [];
  for (let i = 0; i < groups.length; ) {
    const { batch, next } = takeBatch(groups, i, maxOps);
    batches.push(batch);
    i = next;
  }
  return batches;
}

async function listAll(
  agent: Agent,
  dest: WriteDestination,
  repo: string,
  collection: string,
): Promise<OldRecord[]> {
  const out: OldRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, dest, { repo, collection, limit: 100, cursor });
    for (const r of res.records) out.push({ rkey: rkeyFromUri(r.uri), value: r.value });
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) return out;
  }
  throw new Error(`more than ${MAX_PAGES} pages of ${collection}`);
}

// Finished (possibly with nothing to do): record it, don't run again.
// Skipped: old records exist but this token may not delete them (see
// MigrationOpts.canWriteOld); nothing was written, try again later.
// Paused: the account's write budget is down to the reserve (or the server
// refused a batch); what was moved stays moved, go on after `until` (epoch
// ms).
export type MigrationResult =
  | { status: "done"; where: "repo" | "space"; moved: number; alreadyMoved: number }
  | { status: "skipped"; where: "repo"; reason: "no-grant"; pending: number }
  | { status: "paused"; where: "repo"; moved: number; alreadyMoved: number; pending: number; until: number };

// When a paused move's next go is unknown (a refusal without a reset time).
export const MIGRATION_PAUSE_FALLBACK_MS = 15 * 60 * 1000;

export interface MigrationOpts {
  // False for a token whose granted scope can't delete in the old
  // collections (computer.sims.log.watch, at.stim.tv.watch): a spaces-client
  // token issued before both clients' scopes carried
  // `repo:<old>?action=delete` (src/lib/atproto/scopes.ts; the appview
  // decides from the token's scope). Moving would fail on the deletes, so
  // with old records present the move is skipped cleanly (nothing written,
  // not recorded as done) and runs after a later sign-in. Default true.
  canWriteOld?: boolean;
}

/** Public repo: move every old diary record to the new collection. */
export async function movePublicDiary(
  agent: Agent,
  did: string,
  opts: MigrationOpts = {},
): Promise<MigrationResult> {
  const sources: Source[] = [
    { collection: INTERIM_WATCH, records: await listAll(agent, PUBLIC_REPO, did, INTERIM_WATCH) },
    { collection: OLD_WATCH, records: await listAll(agent, PUBLIC_REPO, did, OLD_WATCH) },
  ];
  if (sources.every((s) => s.records.length === 0)) {
    return { status: "done", where: "repo", moved: 0, alreadyMoved: 0 };
  }
  if (opts.canWriteOld === false) {
    const pending = new Set(sources.flatMap((s) => s.records.map((r) => r.rkey))).size;
    return { status: "skipped", where: "repo", reason: "no-grant", pending };
  }
  const existingNew = new Set((await listAll(agent, PUBLIC_REPO, did, NEW_WATCH)).map((r) => r.rkey));
  const groups = moveGroups(sources, existingNew);
  let moved = 0;
  let alreadyMoved = 0;
  for (let i = 0; i < groups.length; ) {
    const paused = (until: number | null) => ({
      status: "paused" as const,
      where: "repo" as const,
      moved,
      alreadyMoved,
      pending: groups.length - i,
      until: until ?? budgetNow() + MIGRATION_PAUSE_FALLBACK_MS,
    });
    // Leave the reserve for interactive writes: stop when even the next
    // group doesn't fit the bulk allowance.
    const allowance = bulkAllowance(did);
    if (allowance.points < batchPoints(groups[i])) return paused(allowance.until);
    const { batch, next } = takeBatch(groups, i, MAX_OPS, allowance.points);
    try {
      await applyWrites(agent, PUBLIC_REPO, { repo: did, writes: batch, validate: false });
    } catch (err) {
      const resetAt = rateLimitResetAt(err);
      if (resetAt !== undefined) return paused(resetAt);
      throw err;
    }
    i = next;
    const created = new Set(batch.filter((w) => w.op === "create").map((w) => w.rkey));
    moved += created.size;
    alreadyMoved += new Set(batch.filter((w) => !created.has(w.rkey)).map((w) => w.rkey)).size;
  }
  return { status: "done", where: "repo", moved, alreadyMoved };
}

/**
 * Diary space: a no-op that completes (see the header). Alpha space data,
 * the only place old-named space records existed, is gone after the beta
 * upgrade.
 */
export async function migrateDiarySpace(): Promise<MigrationResult> {
  return { status: "done", where: "space", moved: 0, alreadyMoved: 0 };
}

/** Runs the account's migration for where its diary lives now. */
export function migrateAccount(
  agent: Agent,
  did: string,
  diary: WriteDestination,
  opts: MigrationOpts = {},
): Promise<MigrationResult> {
  return diary.kind === "space" ? migrateDiarySpace() : movePublicDiary(agent, did, opts);
}
