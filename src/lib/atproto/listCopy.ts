/**
 * The account's lists as list readers on the PDS path see them, and the gate
 * every list write goes through. (The name is historical: until December
 * 2026 this module copied an account's Popfeed shelves into at.stim.tv.*
 * once. tvlog no longer copies; it reads Popfeed where it lives,
 * src/lib/sources.)
 *
 *  - readListRecords: the account's own at.stim.tv.list / .listItem records
 *    with its Popfeed TV shelves merged in (src/lib/sources/popfeed.ts
 *    mergeListSources: per show, tvlog's own item decides when there is
 *    one, else Popfeed's), plus the three shelf list records when neither
 *    has them. Read only.
 *
 *  - ensureOwnLists: refuses (ReauthRequiredError) a session whose granted
 *    scope can't write the list collections (signed in before the lists
 *    moved to at.stim.tv in December 2026), and creates the account's three
 *    empty shelf list records the first time it writes to a list.
 *
 * Standalone-loadable (relative .ts imports, no @/ alias) so the checks can
 * drive it with a fake agent.
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, applyWrites, listRecords, type BatchWrite } from "./write.ts";
import { singleton } from "../singleton.ts";
import { rkeyFromUri } from "./writeObserver.ts";
import { ReauthRequiredError, scopeCanWriteLists } from "./scopes.ts";
import { popfeedListsNow } from "../sources/read.ts";
import { mergeListSources, type SourceLists } from "../sources/popfeed.ts";
import { LIST_COLLECTION, LIST_ITEM_COLLECTION, SHELF_LIST_TYPES, listUriFor, shelfListRecord, shelfListRkey, type KeyedRecord, type ListRecordIn } from "../lists.ts";

// Matches the importer's / backfill's ceiling: 50,000 records.
const MAX_PAGES = 500;

type ListedRecord = KeyedRecord & { uri: string; cid: string };

/** Every record of `collection` in the account's public repo, newest key first. */
export async function listAll(agent: Agent, repo: string, collection: string): Promise<ListedRecord[]> {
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

/** A list record as readers meet it: uri + cid ("" when not written) + value. */
export type ReadRecord = ListRecordIn & { cid: string };

/** The three shelf list records as they would be written (cid ""), for an account that has none. */
export function emptyShelves(did: string, now: string): SourceLists {
  return {
    lists: SHELF_LIST_TYPES.map((t) => ({ uri: listUriFor(did, shelfListRkey(t)), cid: "", value: shelfListRecord(t, now) })),
    items: [],
  };
}

/**
 * The account's lists and items (uri + cid + value, newest key first): its
 * own records with its Popfeed TV shelves merged in (see the header).
 */
export async function readListRecords(agent: Agent, did: string): Promise<{ lists: ReadRecord[]; items: ReadRecord[] }> {
  const [ownLists, ownItems] = await Promise.all([listAll(agent, did, LIST_COLLECTION), listAll(agent, did, LIST_ITEM_COLLECTION)]);
  // The account's stored Popfeed snapshot (no network; src/lib/sources/read.ts).
  const popfeed = popfeedListsNow(did);
  const strip = (r: ListedRecord): ReadRecord => ({ uri: r.uri, cid: r.cid, value: r.value });
  const merged = mergeListSources({ lists: ownLists.map(strip), items: ownItems.map(strip) }, popfeed);
  return mergeListSources(merged, emptyShelves(did, new Date().toISOString()));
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

const G = singleton("__tvlogShelvesKnown", () => ({ known: new Set<string>(), inflight: new Map<string, Promise<void>>() }));

/** For checks: forget which accounts are known to have their shelves. */
export function resetShelvesKnown(): void {
  G.known.clear();
  G.inflight.clear();
}

/**
 * Before any list write: refuse a session that can't write the list
 * collections (ReauthRequiredError: "sign in again"), then make sure the
 * account has its three shelf list records (at.stim.tv.list, tvlog's own,
 * fixed keys; created once, empty, the first time it writes to a list).
 * Remembered per process; concurrent callers share one check.
 */
export async function ensureOwnLists(agent: Agent, did: string): Promise<void> {
  if (!(await sessionCanWriteLists(agent))) throw new ReauthRequiredError();
  if (G.known.has(did)) return;
  let p = G.inflight.get(did);
  if (!p) {
    p = (async () => {
      const have = new Set((await listAll(agent, did, LIST_COLLECTION)).map((r) => r.rkey));
      const now = new Date().toISOString();
      const writes: BatchWrite[] = SHELF_LIST_TYPES.filter((t) => !have.has(shelfListRkey(t))).map((t) => ({
        op: "create",
        collection: LIST_COLLECTION,
        rkey: shelfListRkey(t),
        value: shelfListRecord(t, now),
      }));
      if (writes.length > 0) await applyWrites(agent, PUBLIC_REPO, { repo: did, writes, validate: false });
      G.known.add(did);
    })().finally(() => G.inflight.delete(did));
    G.inflight.set(did, p);
  }
  await p;
}
