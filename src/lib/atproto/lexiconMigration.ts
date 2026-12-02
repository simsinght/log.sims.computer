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
 *   - Diary space (at.stim.tv.diary): records from the old-typed space
 *     (computer.sims.log.diary) are copied in as at.stim.tv.log — nothing is
 *     deleted there; the old space, its records and members stay as they
 *     were. Records already in the new space under at.stim.tv.watch are moved
 *     to at.stim.tv.log within it: creates first, and the old copies deleted
 *     only after their creates succeeded (in a later call). The shared
 *     watchlist space is NOT migrated (multi-writer: members' entries live in
 *     their own repos); see docs/lexicons.md.
 *
 * Standalone-loadable (relative .ts imports, no @/ alias) so
 * scripts/lexicon-migration-check.ts can drive it with a fake agent.
 */
import type { Agent } from "@atproto/api";
import {
  PUBLIC_REPO,
  applyWrites,
  applyWritesCreate,
  listRecords,
  type BatchWrite,
  type WriteDestination,
} from "./write.ts";
import { formatSpaceUri } from "./space-uri.ts";
import { rkeyFromUri } from "./writeObserver.ts";
import { withRateLimit } from "../import/records.ts";

// The name the appview records completion under (one row per account). A
// new name (the record became at.stim.tv.log), so accounts that completed the
// first cut run again.
export const LEXICON_MIGRATION = "2026-12-01 computer.sims.log / at.stim.tv.watch -> at.stim.tv.log";

export const OLD_WATCH = "computer.sims.log.watch";
// The diary record's name in the first cut of the rename (acefd3b).
export const INTERIM_WATCH = "at.stim.tv.watch";
export const OLD_WATCHLIST_ITEM = "computer.sims.log.watchlistItem";
export const OLD_DIARY_SPACE_TYPE = "computer.sims.log.diary";
// Duplicated from records.ts / spaces.ts (they can't load standalone);
// scripts/lexicon-migration-check.ts asserts they stay equal.
export const NEW_WATCH = "at.stim.tv.log";
export const NEW_WATCHLIST_ITEM = "at.stim.tv.watchlistItem";
export const NEW_DIARY_SPACE_TYPE = "at.stim.tv.diary";
const DIARY_SKEY = "diary";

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
 * Pure: the applyWrites batches that move `sources` into the new collection.
 * Each rkey is a group — a create (unless the new collection already has
 * that rkey) plus a delete per source collection holding it — and a group is
 * never split across batches, so every delete commits with its create.
 */
export function planPublicMove(
  sources: Source[],
  existingNew: ReadonlySet<string>,
  maxOps = MAX_OPS,
): BatchWrite[][] {
  const batches: BatchWrite[][] = [];
  let cur: BatchWrite[] = [];
  for (const [rkey, { value, from }] of byRkey(sources)) {
    const group: BatchWrite[] = [];
    if (!existingNew.has(rkey)) {
      group.push({ op: "create", collection: NEW_WATCH, rkey, value: renamedValue(value, NEW_WATCH) });
    }
    for (const collection of from) group.push({ op: "delete", collection, rkey });
    if (cur.length + group.length > maxOps) {
      batches.push(cur);
      cur = [];
    }
    cur.push(...group);
  }
  if (cur.length > 0) batches.push(cur);
  return batches;
}

/** Pure: the space records still to create (the new collection lacks their rkey). */
export function planSpaceCopy(
  sources: Source[],
  existingNew: ReadonlySet<string>,
): { collection: string; rkey: string; value: Record<string, unknown> }[] {
  return [...byRkey(sources)]
    .filter(([rkey]) => !existingNew.has(rkey))
    .map(([rkey, { value }]) => ({ collection: NEW_WATCH, rkey, value: renamedValue(value, NEW_WATCH) }));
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

export type MigrationResult =
  // Finished (possibly with nothing to do): record it, don't run again.
  | { status: "done"; where: "repo" | "space"; moved: number; alreadyMoved: number }
  // Couldn't finish for a reason that may clear (e.g. this token can't read
  // the old space): don't record completion; try again later.
  | { status: "deferred"; where: "space"; reason: string };

export interface MigrationOpts {
  onWait?: (ms: number) => void;
  // Spaces accounts: make sure the new-typed diary space exists (spaces.ts's
  // ensureDiarySpace; injected so this module stays standalone).
  ensureDiarySpace?: (agent: Agent, did: string) => Promise<string>;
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
  const existingNew = new Set((await listAll(agent, PUBLIC_REPO, did, NEW_WATCH)).map((r) => r.rkey));
  let moved = 0;
  let alreadyMoved = 0;
  for (const batch of planPublicMove(sources, existingNew)) {
    await withRateLimit(() => applyWrites(agent, PUBLIC_REPO, { repo: did, writes: batch, validate: false }), {
      onWait: opts.onWait,
    });
    const created = new Set(batch.filter((w) => w.op === "create").map((w) => w.rkey));
    moved += created.size;
    alreadyMoved += new Set(batch.filter((w) => !created.has(w.rkey)).map((w) => w.rkey)).size;
  }
  return { status: "done", where: "repo", moved, alreadyMoved };
}

// The space is gone/never existed (nothing to copy), or this token may not
// read it (an OAuth token now carries only the at.stim.tv grants; an
// app-password session can still read the old one).
function classifySpaceError(err: unknown): "missing" | "forbidden" | null {
  const e = err as { status?: number; error?: string; message?: string };
  const text = `${e?.error ?? ""} ${e?.message ?? ""}`.toLowerCase();
  if (e?.status === 403 || /scope|forbidden|not permitted|unauthorized/.test(text)) return "forbidden";
  if (/spacenotfound|reponotfound|not found|does not exist|could not locate/.test(text)) return "missing";
  return null;
}

/**
 * Diary space: copy the old-typed space's records into the new-typed one and
 * move the new space's at.stim.tv.watch records to at.stim.tv.log.
 */
export async function migrateDiarySpace(
  agent: Agent,
  did: string,
  newSpaceUri: string,
  opts: MigrationOpts = {},
): Promise<MigrationResult> {
  const oldSpaceUri = formatSpaceUri({ authority: did, type: OLD_DIARY_SPACE_TYPE, skey: DIARY_SKEY });
  let oldRecords: OldRecord[] = [];
  let deferred: string | null = null;
  try {
    oldRecords = await listAll(agent, { kind: "space", spaceUri: oldSpaceUri }, did, OLD_WATCH);
  } catch (err) {
    const kind = classifySpaceError(err);
    if (kind === "forbidden") deferred = "old space not readable";
    else if (kind !== "missing") throw err;
  }

  const dest: WriteDestination = { kind: "space", spaceUri: newSpaceUri };
  await opts.ensureDiarySpace?.(agent, did);
  // The new space missing (no ensure given) reads as empty.
  const listNew = async (collection: string) => {
    try {
      return await listAll(agent, dest, did, collection);
    } catch (err) {
      if (classifySpaceError(err) === "missing") return [];
      throw err;
    }
  };
  const interim = await listNew(INTERIM_WATCH);
  const existingNew = new Set((await listNew(NEW_WATCH)).map((r) => r.rkey));
  const sources: Source[] = [
    { collection: INTERIM_WATCH, records: interim },
    { collection: OLD_WATCH, records: oldRecords },
  ];
  const creates = planSpaceCopy(sources, existingNew);
  for (let i = 0; i < creates.length; i += MAX_OPS) {
    const batch = creates.slice(i, i + MAX_OPS);
    await withRateLimit(() => applyWritesCreate(agent, dest, { repo: did, creates: batch, validate: false }), {
      onWait: opts.onWait,
    });
  }
  // Every interim rkey now exists as at.stim.tv.log (the creates above
  // succeeded, or it already did): drop the interim copies.
  const deletes: BatchWrite[] = interim.map((r) => ({ op: "delete", collection: INTERIM_WATCH, rkey: r.rkey }));
  for (let i = 0; i < deletes.length; i += MAX_OPS) {
    const batch = deletes.slice(i, i + MAX_OPS);
    await withRateLimit(() => applyWrites(agent, dest, { repo: did, writes: batch }), { onWait: opts.onWait });
  }
  if (deferred) return { status: "deferred", where: "space", reason: deferred };
  const total = new Set([...interim, ...oldRecords].map((r) => r.rkey)).size;
  return { status: "done", where: "space", moved: creates.length, alreadyMoved: total - creates.length };
}

/** Runs the account's migration for where its diary lives now. */
export function migrateAccount(
  agent: Agent,
  did: string,
  diary: WriteDestination,
  opts: MigrationOpts = {},
): Promise<MigrationResult> {
  return diary.kind === "space"
    ? migrateDiarySpace(agent, did, diary.spaceUri, opts)
    : movePublicDiary(agent, did, opts);
}
