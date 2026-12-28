/**
 * The move of an account's shelves and custom lists from Popfeed's records
 * (social.popfeed.feed.list / .listItem) to tvlog's own (at.stim.tv.list /
 * .listItem), December 2026. COPY ONLY: tvlog never modifies or deletes a
 * social.popfeed.* record (people may use Popfeed itself; the old records
 * stay there as a snapshot). What is copied is decided by the pure
 * planListCopy (src/lib/lists.ts).
 *
 * Three pieces:
 *
 *  - copyListsFromPopfeed: the copy. Once an account has any at.stim.tv.list
 *    record it is done (nothing to do, no Popfeed read). Otherwise it reads
 *    the Popfeed records (public reads, no scope), plans the copy, skips
 *    every item key already in the new collection (a copy cut short), and
 *    writes the rest with applyWrites creates: every item first, the list
 *    records last. So "has an at.stim.tv.list record" means "the copy
 *    finished", and a re-run after a failure or a pause carries on where it
 *    stopped without duplicates (the keys are deterministic). Budget-aware
 *    like the old rename migration: batches sized to the bulk allowance
 *    (./writeBudget), "paused" with the time it may go on when the
 *    allowance is spent or the server refuses a batch for the rate limit.
 *
 *  - readListRecords: what list readers read on the PDS path. The account's
 *    own records once the copy has finished; before that, what the copy
 *    WOULD write (the same plan), so no page shows empty shelves while an
 *    account waits for its copy (e.g. a session that must sign in again
 *    first). Read only.
 *
 *  - ensureOwnLists: the gate every list WRITE goes through first. It
 *    refuses (ReauthRequiredError) a session whose granted scope can't write
 *    the new collections (signed in before the move), then runs the copy if
 *    it hasn't finished, so a write never lands in a half-moved account.
 *    Remembered per process once done.
 *
 * Standalone-loadable (relative .ts imports, no @/ alias) so
 * scripts/list-copy-check.ts can drive it with a fake agent.
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, applyWrites, listRecords, type BatchWrite } from "./write.ts";
import { rkeyFromUri } from "./writeObserver.ts";
import {
  POINTS,
  RateLimitedError,
  bulkAllowance,
  now as budgetNow,
  rateLimitResetAt,
} from "./writeBudget.ts";
import { ReauthRequiredError, scopeCanWriteLists } from "./scopes.ts";
import { popfeedLists, popfeedReadOn } from "../sources/read.ts";
import { mergeListSources } from "../sources/popfeed.ts";
import { invalidateListItems } from "./listItemCache.ts";
import {
  LIST_COLLECTION,
  LIST_ITEM_COLLECTION,
  POPFEED_LIST_COLLECTION,
  POPFEED_LIST_ITEM_COLLECTION,
  copyPlanRecords,
  planListCopy,
  type KeyedRecord,
  type ListCopyPlan,
  type ListRecordIn,
} from "../lists.ts";
import { singleton } from "../singleton.ts";

// The name the appview records completion under (account_migrations).
export const LIST_COPY_MIGRATION = "2026-12-08 social.popfeed.feed.list* -> at.stim.tv.list*";

// applyWrites accepts up to 200 operations per request.
const MAX_OPS = 200;
// Matches the importer's / backfill's ceiling: 50,000 records.
const MAX_PAGES = 500;
// When a paused copy's next go is unknown (a refusal without a reset time).
export const COPY_PAUSE_FALLBACK_MS = 15 * 60 * 1000;

type ListedRecord = KeyedRecord & { uri: string; cid: string };

async function listAll(agent: Agent, repo: string, collection: string): Promise<ListedRecord[]> {
  const out: ListedRecord[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, PUBLIC_REPO, { repo, collection, limit: 100, cursor });
    for (const r of res.records) out.push({ uri: r.uri, cid: r.cid, rkey: rkeyFromUri(r.uri), value: r.value });
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) return out;
  }
  throw new Error(`more than ${MAX_PAGES} pages of ${collection}`);
}

/** Whether the account has any at.stim.tv.list record (one page of one). */
export async function hasOwnLists(agent: Agent, did: string): Promise<boolean> {
  const res = await listRecords(agent, PUBLIC_REPO, { repo: did, collection: LIST_COLLECTION, limit: 1 });
  return res.records.length > 0;
}

/** The copy plan for an account, from its Popfeed records (read only). */
export async function planFromPopfeed(agent: Agent, did: string): Promise<ListCopyPlan> {
  const [lists, items] = await Promise.all([
    listAll(agent, did, POPFEED_LIST_COLLECTION),
    listAll(agent, did, POPFEED_LIST_ITEM_COLLECTION),
  ]);
  return planListCopy(did, lists, items, new Date(budgetNow()).toISOString());
}

export type CopyResult =
  | {
      status: "done";
      // True when the account already had its own lists (nothing read or written).
      already: boolean;
      lists: number;
      items: number;
      // Items already in the new collection from an earlier, cut-short run.
      itemsAlreadyThere: number;
      skipped: ListCopyPlan["skipped"];
    }
  | { status: "paused"; written: number; pending: number; until: number };

/** Pure: the creates for a plan, given the item keys already written. */
export function copyWrites(plan: ListCopyPlan, existingItemKeys: ReadonlySet<string>): BatchWrite[] {
  return [
    ...plan.items
      .filter((r) => !existingItemKeys.has(r.rkey))
      .map((r): BatchWrite => ({ op: "create", collection: LIST_ITEM_COLLECTION, rkey: r.rkey, value: r.value })),
    ...plan.lists.map((r): BatchWrite => ({ op: "create", collection: LIST_COLLECTION, rkey: r.rkey, value: r.value })),
  ];
}

/** Copies the account's Popfeed TV lists once (see the header). Never deletes. */
export async function copyListsFromPopfeed(agent: Agent, did: string): Promise<CopyResult> {
  if (await hasOwnLists(agent, did)) {
    return {
      status: "done",
      already: true,
      lists: 0,
      items: 0,
      itemsAlreadyThere: 0,
      skipped: { otherLists: 0, olderCustomLists: 0, mixedCustomLists: 0, items: 0 },
    };
  }
  const plan = await planFromPopfeed(agent, did);
  const existing = new Set((await listAll(agent, did, LIST_ITEM_COLLECTION)).map((r) => r.rkey));
  const writes = copyWrites(plan, existing);
  let written = 0;
  while (written < writes.length) {
    const allowance = bulkAllowance(did);
    const fit = Math.floor(allowance.points / POINTS.create);
    if (fit < 1) {
      return {
        status: "paused",
        written,
        pending: writes.length - written,
        until: allowance.until ?? budgetNow() + COPY_PAUSE_FALLBACK_MS,
      };
    }
    // The list records go together, in the last batch (the "finished" mark).
    let n = Math.min(MAX_OPS, fit, writes.length - written);
    const listStart = writes.length - plan.lists.length;
    if (written < listStart && written + n > listStart) n = listStart - written;
    if (written >= listStart && n < writes.length - written) {
      // Not enough room for every list record at once: wait for more.
      return {
        status: "paused",
        written,
        pending: writes.length - written,
        until: allowance.until ?? budgetNow() + COPY_PAUSE_FALLBACK_MS,
      };
    }
    const batch = writes.slice(written, written + n);
    try {
      await applyWrites(agent, PUBLIC_REPO, { repo: did, writes: batch, validate: false });
    } catch (err) {
      const resetAt = rateLimitResetAt(err);
      if (resetAt !== undefined) {
        return { status: "paused", written, pending: writes.length - written, until: resetAt ?? budgetNow() + COPY_PAUSE_FALLBACK_MS };
      }
      throw err;
    }
    written += batch.length;
  }
  return {
    status: "done",
    already: false,
    lists: plan.lists.length,
    items: writes.length - plan.lists.length,
    itemsAlreadyThere: plan.items.length - (writes.length - plan.lists.length),
    skipped: plan.skipped,
  };
}

/**
 * The account's lists and items as list readers on the PDS path see them
 * (uri + cid + value, newest key first): its own records once the copy has
 * finished, else what the copy would write (cid "": not written yet).
 * `copied` says which.
 */
export type ReadRecord = ListRecordIn & { cid: string };

export async function readListRecords(
  agent: Agent,
  did: string,
): Promise<{ lists: ReadRecord[]; items: ReadRecord[]; copied: boolean }> {
  // Read-through (src/lib/sources): the account's own records with its
  // Popfeed ones merged in where they live, never copied.
  if (popfeedReadOn()) {
    const [ownLists, ownItems, popfeed] = await Promise.all([
      listAll(agent, did, LIST_COLLECTION),
      listAll(agent, did, LIST_ITEM_COLLECTION),
      popfeedLists(agent, did),
    ]);
    const strip = (r: ListedRecord): ReadRecord => ({ uri: r.uri, cid: r.cid, value: r.value });
    const merged = mergeListSources({ lists: ownLists.map(strip), items: ownItems.map(strip) }, popfeed);
    return { ...merged, copied: ownLists.length > 0 };
  }
  const own = await listAll(agent, did, LIST_COLLECTION);
  if (own.length > 0) {
    noteCopied(did);
    const items = await listAll(agent, did, LIST_ITEM_COLLECTION);
    const strip = (r: ListedRecord): ReadRecord => ({ uri: r.uri, cid: r.cid, value: r.value });
    return { lists: own.map(strip), items: items.map(strip), copied: true };
  }
  const plan = await planFromPopfeed(agent, did);
  const recs = copyPlanRecords(did, plan);
  const unwritten = (r: ListRecordIn): ReadRecord => ({ ...r, cid: "" });
  return { lists: recs.lists.map(unwritten), items: recs.items.map(unwritten), copied: false };
}

// --- the write gate ----------------------------------------------------------

interface GateState {
  copied: Set<string>;
  inflight: Map<string, Promise<void>>;
}
const G: GateState = singleton("__tvlogListGate", () => ({ copied: new Set(), inflight: new Map() }));

/** Records that `did`'s copy has finished (this process). */
export function noteCopied(did: string): void {
  G.copied.add(did);
}

export function isKnownCopied(did: string): boolean {
  return G.copied.has(did);
}

/** For checks: forget what this process knows. */
export function resetListGate(): void {
  G.copied.clear();
  G.inflight.clear();
}

/**
 * The scope the agent's OAuth token was granted, without refreshing it;
 * undefined for an app-password agent (no OAuth scope: full repo access).
 * A token that can't be read answers null.
 */
export async function grantedScope(agent: Agent): Promise<string | null | undefined> {
  const manager = (agent as unknown as { sessionManager?: unknown }).sessionManager as
    | { getTokenInfo?: (refresh?: boolean) => Promise<{ scope?: string }> }
    | undefined;
  if (typeof manager?.getTokenInfo !== "function") return undefined;
  try {
    return (await manager.getTokenInfo(false)).scope ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether this session may write the list collections. App-password
 * sessions can write anything. A token whose scope can't be read is let
 * through (the PDS decides; a refusal for scope is turned into the same
 * sign-in prompt, src/lib/apiErrors.ts).
 */
export async function sessionCanWriteLists(agent: Agent): Promise<boolean> {
  const scope = await grantedScope(agent);
  if (scope === undefined || scope === null) return true;
  return scopeCanWriteLists(scope);
}

/**
 * Before any list write: refuse a session that can't write the new
 * collections (ReauthRequiredError: "sign in again"), and finish the
 * account's copy first if it hasn't (RateLimitedError when the write budget
 * leaves no room for it right now). Concurrent callers share one copy.
 */
export async function ensureOwnLists(agent: Agent, did: string): Promise<void> {
  if (!(await sessionCanWriteLists(agent))) throw new ReauthRequiredError();
  // Read-through: Popfeed's records are read where they live; nothing to copy.
  if (popfeedReadOn()) return;
  if (G.copied.has(did)) return;
  let p = G.inflight.get(did);
  if (!p) {
    p = (async () => {
      const r = await copyListsFromPopfeed(agent, did);
      if (r.status === "paused") throw new RateLimitedError(r.until);
      G.copied.add(did);
      if (!r.already) invalidateListItems(did);
    })().finally(() => G.inflight.delete(did));
    G.inflight.set(did, p);
  }
  await p;
}
