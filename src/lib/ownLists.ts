/**
 * The signed-in owner's lists in their space homes (src/lib/listHomes.ts):
 * Friends lists in the friends space, Private lists in the diary space.
 * Only ever asked for the caller's own DID, read with the caller's own
 * session (self-reads; no credential dance).
 *
 * Where they are kept between reads: THIS PROCESS'S MEMORY ONLY, per owner
 * and home, never the appview's SQLite. The public-side tables (lists,
 * list_items, records) are what other viewers' queries read, and a
 * friends or private list's name and shows are as private as a note's
 * text; the friends-notes precedent keeps only what it must (metadata) on
 * disk, and lists don't even need that: an owner has at most 50 lists, so a
 * re-read after a restart is a few pages. The appview's write-through
 * ignores list records written to a space (service.ts onWrite), so a space
 * list can never reach those tables by accident.
 *
 * How they get here: a listRecords walk of both collections the first time
 * a page needs them (awaited), again in the background when the copy is
 * over STALE_MS old, and write-through from the app's own list writes. The
 * spaces are not on the firehose, so a change by another client shows after
 * the next re-read.
 *
 * Never throws: a home that can't be read (no grant on this token, the PDS
 * down) is empty, or its last good copy is used.
 */
import type { Agent } from "@atproto/api";
import type { AppSession } from "@/lib/session";
import { listRecords, type WriteDestination } from "@/lib/atproto/write";
import { diarySpaceUri, friendsSpaceUri, probeFriendsSpace, detectSpacesCapability, spacesSupportFor } from "@/lib/atproto/spaces";
import { grantedScope } from "@/lib/atproto/listCopy";
import {
  DIARY_SPACE_KEY,
  DIARY_SPACE_TYPE,
  FRIENDS_SPACE_KEY,
  FRIENDS_SPACE_TYPE,
  scopeAllowsSpace,
  scopeCanKeepListsIn,
} from "@/lib/atproto/scopes";
import { resolveIdentity } from "@/lib/atproto/identity";
import { LIST_COLLECTION, LIST_ITEM_COLLECTION, isShelfListType, type ListRecordIn } from "@/lib/lists";
import type { ListHome } from "@/lib/listHomes";
import { count } from "@/lib/metrics/counters";

export type SpaceHome = Exclude<ListHome, "public">;

const STALE_MS = 10 * 60_000;
const FAILED_TTL_MS = 2 * 60_000;
const MAX_PAGES = 300;

interface HomeEntry {
  lists: Map<string, Record<string, unknown>>;
  items: Map<string, Record<string, unknown>>;
  at: number;
  // False when the last read failed (and nothing good was there before).
  ok: boolean;
}

interface Globals {
  homes: Map<string, HomeEntry>;
  running: Map<string, Promise<void>>;
  // `${did} ${home}` -> record keys the app wrote while a re-read ran.
  touched: Map<string, Set<string>>;
}

const g = globalThis as unknown as { __tvlogOwnLists?: Globals };
const S: Globals = (g.__tvlogOwnLists ??= { homes: new Map(), running: new Map(), touched: new Map() });

export function homeSpaceUri(did: string, home: SpaceHome): string {
  return home === "friends" ? friendsSpaceUri(did) : diarySpaceUri(did);
}

export function homeDest(did: string, home: ListHome): WriteDestination {
  return home === "public" ? { kind: "publicRepo" } : { kind: "space", spaceUri: homeSpaceUri(did, home) };
}

function key(did: string, home: SpaceHome): string {
  return `${did} ${home}`;
}

function errName(err: unknown): string {
  const e = err as { name?: string; status?: number; error?: string };
  return [e?.name, e?.status, e?.error].filter((x) => x !== undefined && x !== "").join(":") || "unknown";
}

function detached<T>(fn: () => T): T {
  const root = (globalThis as { __tvlogRootContext?: <R>(f: () => R) => R }).__tvlogRootContext;
  return root ? root(fn) : fn();
}

function isMissingSpace(err: unknown): boolean {
  const e = err as { error?: string; message?: string };
  return /SpaceNotFound|RepoNotFound/i.test(`${e?.error ?? ""} ${e?.message ?? ""}`);
}

/** Whether this token may read the account's own space for `home` (undefined: an app password; try). */
async function mayRead(agent: Agent, did: string, home: SpaceHome): Promise<boolean> {
  const scope = await grantedScope(agent);
  if (scope === undefined || scope === null) return true;
  const target =
    home === "friends"
      ? { spaceType: FRIENDS_SPACE_TYPE, authority: did, skey: FRIENDS_SPACE_KEY }
      : { spaceType: DIARY_SPACE_TYPE, authority: did, skey: DIARY_SPACE_KEY };
  return scopeAllowsSpace(scope, { ...target, action: "read" });
}

async function readAll(agent: Agent, did: string, home: SpaceHome, collection: string): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  const dest = homeDest(did, home);
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await listRecords(agent, dest, { repo: did, collection, limit: 100, cursor });
    for (const r of res.records) out.set(r.uri.split("/").pop() ?? "", r.value);
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) return out;
  }
  throw new Error(`more than ${MAX_PAGES} pages of ${collection}`);
}

function sync(agent: Agent, did: string, home: SpaceHome): Promise<void> {
  const k = key(did, home);
  const inflight = S.running.get(k);
  if (inflight) return inflight;
  const touched = new Set<string>();
  S.touched.set(k, touched);
  const p = detached(async () => {
    if (!(await mayRead(agent, did, home))) {
      S.homes.set(k, { lists: new Map(), items: new Map(), at: Date.now(), ok: false });
      return;
    }
    let lists: Map<string, Record<string, unknown>>;
    let items: Map<string, Record<string, unknown>>;
    try {
      [lists, items] = await Promise.all([
        readAll(agent, did, home, LIST_COLLECTION),
        readAll(agent, did, home, LIST_ITEM_COLLECTION),
      ]);
    } catch (err) {
      if (isMissingSpace(err)) {
        lists = new Map();
        items = new Map();
      } else {
        throw err;
      }
    }
    count("ownLists.reads");
    // Writes the app made while this ran win over what the read saw.
    const prev = S.homes.get(k);
    for (const t of touched) {
      const [coll, rkey] = t.split("/");
      const from = coll === LIST_COLLECTION ? prev?.lists : prev?.items;
      const to = coll === LIST_COLLECTION ? lists : items;
      const v = from?.get(rkey);
      if (v) to.set(rkey, v);
      else to.delete(rkey);
    }
    S.homes.set(k, { lists, items, at: Date.now(), ok: true });
  });
  const tracked = p
    .catch((err) => {
      count("ownLists.readFailures");
      console.warn("[ownLists] space read failed; lists there absent or as last read", { home, error: errName(err) });
      const prev = S.homes.get(k);
      if (prev?.ok) prev.at = Date.now() - STALE_MS + FAILED_TTL_MS;
      else S.homes.set(k, { lists: new Map(), items: new Map(), at: Date.now() - STALE_MS + FAILED_TTL_MS, ok: false });
    })
    .finally(() => {
      S.running.delete(k);
      S.touched.delete(k);
    });
  S.running.set(k, tracked);
  return tracked;
}

function toIn(did: string, collection: string, m: Map<string, Record<string, unknown>>): ListRecordIn[] {
  return [...m].map(([rkey, value]) => ({ uri: `at://${did}/${collection}/${rkey}`, value }));
}

/**
 * The owner's list and (non-shelf) item records in a space home. Reads the
 * space when nothing has been read yet (awaited) or the copy is stale (in
 * the background). `ok` is false when the home couldn't be read.
 */
export async function spaceHomeRecords(
  agent: Agent,
  did: string,
  home: SpaceHome,
): Promise<{ lists: ListRecordIn[]; items: ListRecordIn[]; ok: boolean }> {
  try {
    const k = key(did, home);
    let e = S.homes.get(k);
    // at 0: only write-through so far (nothing read yet): read it all now.
    if (!e || e.at === 0) {
      await sync(agent, did, home);
      e = S.homes.get(k);
    } else if (Date.now() - e.at > STALE_MS) {
      void sync(agent, did, home);
    }
    if (!e) return { lists: [], items: [], ok: false };
    return {
      lists: toIn(did, LIST_COLLECTION, e.lists),
      items: toIn(did, LIST_ITEM_COLLECTION, e.items).filter((it) => !isShelfListType(it.value.listType)),
      ok: e.ok,
    };
  } catch (err) {
    console.warn("[ownLists] read failed; lists absent", { home, error: errName(err) });
    return { lists: [], items: [], ok: false };
  }
}

/** Write-through for one record the app just wrote to a space home (null: deleted). */
export function recordSpaceListWrite(
  did: string,
  home: SpaceHome,
  collection: string,
  rkey: string,
  value: Record<string, unknown> | null,
): void {
  try {
    const k = key(did, home);
    S.touched.get(k)?.add(`${collection}/${rkey}`);
    let e = S.homes.get(k);
    if (!e) {
      // Nothing read yet: the next read is a full one anyway, but keep the
      // write so a read started before it can't drop it.
      e = { lists: new Map(), items: new Map(), at: 0, ok: false };
      S.homes.set(k, e);
    }
    const m = collection === LIST_COLLECTION ? e.lists : e.items;
    if (value) m.set(rkey, value);
    else m.delete(rkey);
  } catch {
    // the next re-read repairs it
  }
}

/** Forget an owner's cached homes (sign-out, tests). */
export function forgetOwnLists(did: string): void {
  for (const h of ["friends", "private"] as const) S.homes.delete(key(did, h));
}

// --- what this session may do ----------------------------------------------------

/**
 * Whether this session can keep a list in a space home:
 *  "ok"          yes;
 *  "reauth"      an OAuth token whose grant lacks it (a default-client
 *                token, or a spaces token consented before the permission
 *                set gained the list collections): sign in again, at the
 *                point of use only;
 *  "unavailable" not from this sign-in (a PDS without spaces, an app
 *                password the PDS refuses, or a sign-in made for this that
 *                came back without the grant less than a day ago).
 */
export type HomeAccess = "ok" | "reauth" | "unavailable";

export const LISTS_GRANT_QUIET_MS = 24 * 60 * 60_000;

const probes = new Map<string, { ok: boolean; at: number }>();
const PROBE_TTL_MS = 10 * 60_000;

async function probe(agent: Agent, did: string, home: SpaceHome): Promise<boolean> {
  const k = key(did, home);
  const hit = probes.get(k);
  if (hit && Date.now() - hit.at < PROBE_TTL_MS) return hit.ok;
  let ok = false;
  try {
    if (home === "friends") {
      const r = await probeFriendsSpace(agent, did);
      ok = r === "exists" || r === "missing";
    } else {
      const r = await detectSpacesCapability(agent, did);
      ok = r.capable && !r.unauthorized;
    }
  } catch {
    ok = false;
  }
  probes.set(k, { ok, at: Date.now() });
  return ok;
}

/** Pure: access from a granted scope (or "probe" when only the PDS can say). */
export function homeAccessFromScope(
  scope: string | null | undefined,
  did: string,
  home: SpaceHome,
  session: { method?: string; listsGrantMissingAt?: number },
  now: number = Date.now(),
): HomeAccess | "probe" {
  if (session.method !== "oauth") return session.method === "app_password" ? "probe" : "unavailable";
  if (typeof scope !== "string") return "probe";
  if (scopeCanKeepListsIn(scope, did, home)) return "ok";
  if (session.listsGrantMissingAt && now - session.listsGrantMissingAt < LISTS_GRANT_QUIET_MS) return "unavailable";
  return "reauth";
}

/** Friends and Private access for this session (never throws). */
export async function listHomeAccess(
  agent: Agent,
  session: AppSession,
): Promise<Record<SpaceHome, HomeAccess>> {
  const did = agent.did;
  const none = { friends: "unavailable", private: "unavailable" } as const;
  if (!did) return none;
  try {
    const pdsUrl = session.pdsUrl ?? (await resolveIdentity(did)).pdsUrl;
    if ((await spacesSupportFor(pdsUrl)) === "unsupported") return none;
    const scope = session.method === "oauth" ? await grantedScope(agent) : undefined;
    const out = { ...none } as Record<SpaceHome, HomeAccess>;
    for (const home of ["friends", "private"] as const) {
      const a = homeAccessFromScope(scope, did, home, session);
      out[home] = a === "probe" ? ((await probe(agent, did, home)) ? "ok" : "unavailable") : a;
    }
    return out;
  } catch {
    return none;
  }
}
