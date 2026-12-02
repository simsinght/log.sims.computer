/**
 * One-time move of an account's diary from the old lexicon namespace
 * (computer.sims.log.*, renamed to at.stim.tv.* on 2026-12-01). The app reads
 * and writes only the new names; this brings existing records across.
 *
 *   - Public-repo diary: every computer.sims.log.watch record is re-written as
 *     at.stim.tv.watch under the SAME rkey and the old one deleted, the pair in
 *     one applyWrites call (one atomic repo commit, so the old record only goes
 *     once the new one exists). Already-moved rkeys just get the old copy
 *     deleted. Re-running is safe: nothing old left means nothing to do.
 *   - Diary space: the old-typed space (computer.sims.log.diary) is copied,
 *     record by record, into the new-typed one (at.stim.tv.diary). Nothing is
 *     deleted — the old space, its records and its members stay as they were.
 *     The shared watchlist space is NOT migrated (multi-writer: members' entries
 *     live in their own repos); see docs/lexicons.md.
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

// The name the appview records completion under (one row per account).
export const LEXICON_MIGRATION = "2026-12-01 computer.sims.log -> at.stim.tv";

export const OLD_WATCH = "computer.sims.log.watch";
export const OLD_WATCHLIST_ITEM = "computer.sims.log.watchlistItem";
export const OLD_DIARY_SPACE_TYPE = "computer.sims.log.diary";
// Duplicated from records.ts / spaces.ts (they can't load standalone);
// scripts/lexicon-migration-check.ts asserts they stay equal.
export const NEW_WATCH = "at.stim.tv.watch";
export const NEW_WATCHLIST_ITEM = "at.stim.tv.watchlistItem";
export const NEW_DIARY_SPACE_TYPE = "at.stim.tv.diary";
const DIARY_SKEY = "diary";

// Old collection -> new collection, for purging the appview's old rows.
export const RENAMED_COLLECTIONS: Record<string, string> = {
  [OLD_WATCH]: NEW_WATCH,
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

export function renamedValue(
  value: Record<string, unknown>,
  type: string,
): Record<string, unknown> {
  return { ...value, $type: type };
}

/**
 * Pure: the applyWrites batches that move `old` into the new collection. Each
 * record is a (create new, delete old) pair — or just the delete when the new
 * collection already has that rkey — and a pair is never split across
 * batches, so every delete commits together with its create.
 */
export function planPublicMove(
  old: OldRecord[],
  existingNew: ReadonlySet<string>,
  maxOps = MAX_OPS,
): BatchWrite[][] {
  const batches: BatchWrite[][] = [];
  let cur: BatchWrite[] = [];
  for (const r of old) {
    const group: BatchWrite[] = [];
    if (!existingNew.has(r.rkey)) {
      group.push({
        op: "create",
        collection: NEW_WATCH,
        rkey: r.rkey,
        value: renamedValue(r.value, NEW_WATCH),
      });
    }
    group.push({ op: "delete", collection: OLD_WATCH, rkey: r.rkey });
    if (cur.length + group.length > maxOps) {
      batches.push(cur);
      cur = [];
    }
    cur.push(...group);
  }
  if (cur.length > 0) batches.push(cur);
  return batches;
}

/** Pure: the space records still to copy (the new space lacks their rkey). */
export function planSpaceCopy(
  old: OldRecord[],
  existingNew: ReadonlySet<string>,
): { collection: string; rkey: string; value: Record<string, unknown> }[] {
  return old
    .filter((r) => !existingNew.has(r.rkey))
    .map((r) => ({ collection: NEW_WATCH, rkey: r.rkey, value: renamedValue(r.value, NEW_WATCH) }));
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
  // Couldn't run now for a reason that may clear (e.g. this token can't read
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
  const old = await listAll(agent, PUBLIC_REPO, did, OLD_WATCH);
  if (old.length === 0) return { status: "done", where: "repo", moved: 0, alreadyMoved: 0 };
  const existingNew = new Set((await listAll(agent, PUBLIC_REPO, did, NEW_WATCH)).map((r) => r.rkey));
  let moved = 0;
  let alreadyMoved = 0;
  for (const batch of planPublicMove(old, existingNew)) {
    await withRateLimit(() => applyWrites(agent, PUBLIC_REPO, { repo: did, writes: batch, validate: false }), {
      onWait: opts.onWait,
    });
    const creates = batch.filter((w) => w.op === "create").length;
    moved += creates;
    alreadyMoved += batch.length - 2 * creates;
  }
  return { status: "done", where: "repo", moved, alreadyMoved };
}

// The old space is gone/never existed (nothing to copy), or this token may not
// read it (an OAuth token now carries only the at.stim.tv grants; an
// app-password session can still read it).
function classifyOldSpaceError(err: unknown): "missing" | "forbidden" | null {
  const e = err as { status?: number; error?: string; message?: string };
  const text = `${e?.error ?? ""} ${e?.message ?? ""}`.toLowerCase();
  if (e?.status === 403 || /scope|forbidden|not permitted|unauthorized/.test(text)) return "forbidden";
  if (/spacenotfound|reponotfound|not found|does not exist|could not locate/.test(text)) return "missing";
  return null;
}

/** Diary space: copy the old-typed space's records into the new-typed one. */
export async function copyDiarySpace(
  agent: Agent,
  did: string,
  newSpaceUri: string,
  opts: MigrationOpts = {},
): Promise<MigrationResult> {
  const oldSpaceUri = formatSpaceUri({ authority: did, type: OLD_DIARY_SPACE_TYPE, skey: DIARY_SKEY });
  let old: OldRecord[];
  try {
    old = await listAll(agent, { kind: "space", spaceUri: oldSpaceUri }, did, OLD_WATCH);
  } catch (err) {
    const kind = classifyOldSpaceError(err);
    if (kind === "missing") return { status: "done", where: "space", moved: 0, alreadyMoved: 0 };
    if (kind === "forbidden") return { status: "deferred", where: "space", reason: "old space not readable" };
    throw err;
  }
  if (old.length === 0) return { status: "done", where: "space", moved: 0, alreadyMoved: 0 };
  const dest: WriteDestination = { kind: "space", spaceUri: newSpaceUri };
  await opts.ensureDiarySpace?.(agent, did);
  const existingNew = new Set((await listAll(agent, dest, did, NEW_WATCH)).map((r) => r.rkey));
  const creates = planSpaceCopy(old, existingNew);
  for (let i = 0; i < creates.length; i += MAX_OPS) {
    const batch = creates.slice(i, i + MAX_OPS);
    await withRateLimit(() => applyWritesCreate(agent, dest, { repo: did, creates: batch, validate: false }), {
      onWait: opts.onWait,
    });
  }
  return { status: "done", where: "space", moved: creates.length, alreadyMoved: old.length - creates.length };
}

/** Runs the account's migration for where its diary lives now. */
export function migrateAccount(
  agent: Agent,
  did: string,
  diary: WriteDestination,
  opts: MigrationOpts = {},
): Promise<MigrationResult> {
  return diary.kind === "space"
    ? copyDiarySpace(agent, did, diary.spaceUri, opts)
    : movePublicDiary(agent, did, opts);
}
