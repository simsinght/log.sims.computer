/**
 * Someone else's Friends lists (src/lib/listHomes.ts), as a viewer who is
 * their tvlog mutual may see them: on their profile, after their public
 * lists, and on the read-only list page.
 *
 * Privacy rules (the friends-notes ones, src/lib/friendsNotes/server.ts):
 *  - The author's PDS decides who reads: the lists are fetched from the
 *    author's friends space with the VIEWER's own space credential, never the
 *    author's session. A viewer whose sign-in can't read friends spaces sees
 *    none.
 *  - Mutuality is checked from the follow index before fetching and again
 *    after, so an unfollow hides them at once whatever is cached. No follow
 *    index (appview off): none shown.
 *  - What was fetched is held in process memory only, per (viewer, author),
 *    for a minute (never past the credential); nothing on disk.
 *  - Every failure, and a fetch slower than the render budget, is "no
 *    friends lists shown" (the fetch carries on and fills the cache).
 */
import type { Agent } from "@atproto/api";
import { getStore } from "@/lib/appview/service";
import { friendsCredentialExpiry, readFriendsSpaceAs } from "@/lib/friendsNotes/server";
import { LIMITS } from "@/lib/friendsNotes/core";
import {
  LIST_COLLECTION,
  LIST_ITEM_COLLECTION,
  isShelfListType,
  toCustomListDetail,
  toCustomLists,
  type CustomList,
  type CustomListDetail,
  type ListRecordIn,
} from "@/lib/lists";
import { labelled } from "@/lib/listHomes";
import { count, addMsSince } from "@/lib/metrics/counters";

const NEGATIVE_TTL_MS = 2 * 60_000;
// A friend's lists change more often than a page is reloaded: a minute, and
// a list asked for by key that the copy doesn't have is read again (the
// credential is cached apart, so a re-read is only the listRecords calls).
const TTL_MS = 60_000;
const REFRESH_AFTER_MS = 5_000;
// 50 lists fit one page; 500 shows × 50 lists is the most an author can have.
const ITEM_PAGES = 250;

interface Entry {
  lists: ListRecordIn[];
  items: ListRecordIn[];
  expiresAt: number;
  fetchedAt: number;
}

interface Globals {
  cache: Map<string, Entry>;
  inflight: Map<string, Promise<void>>;
}
const g = globalThis as unknown as { __tvlogFriendsLists?: Globals };
const S: Globals = (g.__tvlogFriendsLists ??= { cache: new Map(), inflight: new Map() });

function k(viewer: string, author: string): string {
  return `${viewer} ${author}`;
}

function detached<T>(fn: () => T): T {
  const root = (globalThis as { __tvlogRootContext?: <R>(f: () => R) => R }).__tvlogRootContext;
  return root ? root(fn) : fn();
}

function errName(err: unknown): string {
  const e = err as { name?: string; status?: number; error?: string };
  return [e?.name, e?.status, e?.error].filter((x) => x !== undefined && x !== "").join(":") || "unknown";
}

/** Whether viewer and author follow each other on tvlog (the index); false without one. */
export function isTvMutual(viewer: string, author: string): boolean {
  if (!viewer || !author || viewer === author) return false;
  try {
    return getStore()?.tvMutual(viewer, author) ?? false;
  } catch {
    return false;
  }
}

function prune(): void {
  const now = Date.now();
  for (const [key, e] of S.cache) if (e.expiresAt <= now) S.cache.delete(key);
}

function fetchFor(agent: Agent, viewer: string, author: string): Promise<void> {
  const key = k(viewer, author);
  const inflight = S.inflight.get(key);
  if (inflight) return inflight;
  const p = detached(async () => {
    const started = Date.now();
    try {
      const uri = (c: string, rkey: string) => `at://${author}/${c}/${rkey}`;
      const lists = await readFriendsSpaceAs(agent, viewer, author, LIST_COLLECTION, 1);
      // No list there: no need to read the items.
      const items = lists.length
        ? await readFriendsSpaceAs(agent, viewer, author, LIST_ITEM_COLLECTION, ITEM_PAGES)
        : [];
      const exp = (await friendsCredentialExpiry(agent, viewer, author)) ?? Date.now() + LIMITS.textTtlMs;
      S.cache.set(key, {
        lists: lists.map((r) => ({ uri: uri(LIST_COLLECTION, r.rkey), value: r.value })),
        items: items
          .filter((r) => !isShelfListType(r.value.listType))
          .map((r) => ({ uri: uri(LIST_ITEM_COLLECTION, r.rkey), value: r.value })),
        expiresAt: Math.min(Date.now() + TTL_MS, exp),
        fetchedAt: Date.now(),
      });
      count("friendsLists.fetches");
    } catch (err) {
      // Not a member (yet), no friends space, the PDS down: none for a bit.
      count("friendsLists.fetchFailures");
      console.warn("[friendsLists] friend's lists unreadable", { error: errName(err) });
      S.cache.set(key, { lists: [], items: [], expiresAt: Date.now() + NEGATIVE_TTL_MS, fetchedAt: Date.now() });
    } finally {
      addMsSince("friendsLists.fetchMs", started);
    }
  });
  const tracked = p.finally(() => S.inflight.delete(key));
  S.inflight.set(key, tracked);
  return tracked;
}

/** `p`, or undefined once `ms` have passed (the work carries on). */
async function within(p: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    p.then(() => true, () => true),
    new Promise<boolean>((r) => (timer = setTimeout(() => r(false), ms))),
  ]);
  clearTimeout(timer);
  return done;
}

async function entryFor(opts: {
  agent: Agent;
  viewer: string;
  author: string;
  access: "ok" | "reauth" | "unavailable" | undefined;
  budgetMs?: number;
  // A list the caller wants by key: a copy without it is read again.
  rkey?: string;
}): Promise<Entry | null> {
  if (opts.access !== "ok" || !isTvMutual(opts.viewer, opts.author)) return null;
  prune();
  let e = S.cache.get(k(opts.viewer, opts.author));
  if (
    e &&
    opts.rkey &&
    Date.now() - (e.fetchedAt ?? 0) > REFRESH_AFTER_MS &&
    !e.lists.some((l) => l.uri.endsWith(`/${opts.rkey}`))
  ) {
    S.cache.delete(k(opts.viewer, opts.author));
    e = undefined;
  }
  if (!e) {
    const done = await within(fetchFor(opts.agent, opts.viewer, opts.author), opts.budgetMs ?? LIMITS.renderBudgetMs);
    if (!done) {
      count("friendsLists.renderTimeouts");
      return null;
    }
    e = S.cache.get(k(opts.viewer, opts.author));
  }
  // Again, now: an unfollow while the fetch ran hides them too.
  if (!e || !isTvMutual(opts.viewer, opts.author)) return null;
  return e;
}

/**
 * The author's Friends lists for `viewer` (by name, labelled "friends"), or
 * none: not mutuals, a sign-in that can't read friends spaces, a failure,
 * or slower than the render budget. Never rejects.
 */
export async function friendsListsFor(opts: {
  agent: Agent;
  viewer: string;
  author: string;
  access: "ok" | "reauth" | "unavailable" | undefined;
  budgetMs?: number;
}): Promise<CustomList[]> {
  try {
    const e = await entryFor(opts);
    return e ? labelled(toCustomLists(e.lists, e.items), "friends") : [];
  } catch {
    return [];
  }
}

/** One of the author's Friends lists with its shows for `viewer`, or null (same rules). */
export async function friendsListFor(opts: {
  agent: Agent;
  viewer: string;
  author: string;
  rkey: string;
  access: "ok" | "reauth" | "unavailable" | undefined;
  budgetMs?: number;
}): Promise<CustomListDetail | null> {
  try {
    const e = await entryFor(opts);
    if (!e) return null;
    const list = e.lists.find((l) => l.uri.endsWith(`/${opts.rkey}`)) ?? null;
    const d = toCustomListDetail(list, e.items);
    return d ? { ...d, home: "friends" } : null;
  } catch {
    return null;
  }
}
