/**
 * Friends-only notes, the decisions that don't touch the network: the
 * member-list diff and its batches, the space-write budget, which notes a
 * page may show and which authors it may fetch, and the metadata kept per
 * note (never its text). The wiring (sessions, credentials, the store) is
 * ./server.ts; scripts/friends-notes-check.ts drives this file directly.
 *
 * The model: an author's at.stim.tv.friends space (skey "friends") holds
 * at.stim.tv.note records keyed by the log's rkey, like private notes in
 * the diary space. Its members are the author's tvlog mutuals, read-only.
 * The PDS enforces who can read; tvlog only keeps the list in step and, for
 * a viewer, fetches with the viewer's own space credential.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import { scopeHasFriendsGrant } from "../atproto/scopes.ts";

export const LIMITS = {
  /** putMembers / removeMembers take at most this many DIDs per call. */
  batch: 100,
  /** Space writes the membership sync may spend per author per hour (the PDS allows 5000; 1 point per DID). */
  hourlyPoints: 1000,
  /** A reconcile on the author's app use runs at most this often. */
  reconcileEveryMs: 15 * 60_000,
  /** A failed reconcile (session unusable, PDS down) waits at least this long before the next try. */
  retryMs: 5 * 60_000,
  /** Desired members read from the index, at most (more mutuals than this are not added). */
  maxMembers: 5000,
  /** Friends' notes shown per page, at most. */
  perPage: 10,
  /** Metadata rows considered per page (more than shown: some authors may be skipped). */
  candidates: 40,
  /** Distinct authors whose credential may be minted (or text fetched) during one render. */
  fetchAuthorsPerRender: 5,
  /** Remote fetches in flight across the server. */
  concurrency: 4,
  /** A page waits this long for friends' notes, then renders without them. */
  renderBudgetMs: 1500,
  /** Fetched text is held in process memory at most this long (and less than the credential). */
  textTtlMs: 9 * 60_000,
  /** The owner's own friends-note text, held in memory at most this long. */
  ownTextTtlMs: 10 * 60_000,
  /** Listing pages read from one friends space, at most (100 records each). */
  maxPages: 20,
} as const;

// --- visibility ---------------------------------------------------------------

export type NoteHome = "public" | "friends" | "private";

/** `noteVisibility` from a request body: absent, one of the three, or invalid. */
export function parseNoteHome(raw: unknown): { ok: true; value: NoteHome | undefined } | { ok: false } {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (raw === "public" || raw === "friends" || raw === "private") return { ok: true, value: raw };
  return { ok: false };
}

/**
 * Whether this session can write friends-only notes right now:
 *  "ok"          the token reaches the account's friends space;
 *  "reauth"      an OAuth session whose grant lacks it (a default-client
 *                token, or a spaces token consented before the permission
 *                set gained the friends entry): sign in again, at the point
 *                of use only;
 *  "unavailable" no way from this sign-in (an app password the PDS refuses,
 *                a PDS without spaces, a whole diary in a space).
 */
export type FriendsAccess = "ok" | "reauth" | "unavailable";

/** After a sign-in for friends-only notes came back without the grant: this long before offering it again. */
export const GRANT_MISSING_QUIET_MS = 24 * 60 * 60_000;

/**
 * Friends access from a granted scope (src/lib/friendsNotes/access.ts),
 * or "probe" when only the PDS can say (an app password, or a token whose
 * scope can't be read). See FriendsAccess.
 */
export function accessFromScope(
  scope: string | null | undefined,
  did: string,
  session: { method?: string; friendsGrantMissingAt?: number },
  now: number = Date.now(),
): FriendsAccess | "probe" {
  if (session.method !== "oauth") return session.method === "app_password" ? "probe" : "unavailable";
  if (typeof scope !== "string") return "probe";
  if (scopeHasFriendsGrant(scope, did)) return "ok";
  if (session.friendsGrantMissingAt && now - session.friendsGrantMissingAt < GRANT_MISSING_QUIET_MS) {
    return "unavailable";
  }
  return "reauth";
}

// --- membership ---------------------------------------------------------------

export interface MembershipPlan {
  /** removeMembers calls, ≤ batch DIDs each, all before any add. */
  remove: string[][];
  /** putMembers calls, ≤ batch DIDs each. */
  add: string[][];
  /** Points the plan spends (1 per DID). */
  points: number;
  /** DIDs left for a later run because the budget ran out. */
  deferred: number;
}

/**
 * The calls that turn `current` (listMembers) into `desired` (the mutuals),
 * removals first and in full before any addition, within `budget` points.
 * When the budget can't cover everything, removals still come first: a
 * former friend losing access is never queued behind a new one gaining it.
 */
export function planMembership(
  desired: readonly string[],
  current: readonly string[],
  budget: number,
  batch: number = LIMITS.batch,
): MembershipPlan {
  const want = new Set(desired);
  const have = new Set(current);
  const toRemove = [...have].filter((d) => !want.has(d)).sort();
  const toAdd = [...want].filter((d) => !have.has(d)).sort();
  let left = Math.max(0, Math.floor(budget));
  const take = (list: string[]): string[][] => {
    const out: string[][] = [];
    let i = 0;
    while (i < list.length && left > 0) {
      const n = Math.min(batch, left, list.length - i);
      out.push(list.slice(i, i + n));
      i += n;
      left -= n;
    }
    return out;
  };
  const remove = take(toRemove);
  const add = take(toAdd);
  const done = remove.flat().length + add.flat().length;
  return { remove, add, points: done, deferred: toRemove.length + toAdd.length - done };
}

/** A per-author sliding hour of space-write points. */
export function createSpaceBudget(limit: number = LIMITS.hourlyPoints, now: () => number = Date.now) {
  const spent = new Map<string, { at: number; n: number }[]>();
  function used(did: string): number {
    const cutoff = now() - 3_600_000;
    const list = (spent.get(did) ?? []).filter((e) => e.at > cutoff);
    spent.set(did, list);
    return list.reduce((a, e) => a + e.n, 0);
  }
  return {
    left(did: string): number {
      return Math.max(0, limit - used(did));
    },
    spend(did: string, n: number): void {
      if (n <= 0) return;
      used(did);
      spent.get(did)!.push({ at: now(), n });
    },
  };
}

/** Whether an author's reconcile is due: never run, or the last one is older than `everyMs`. */
export function reconcileDue(lastAt: number | null | undefined, now: number, everyMs: number = LIMITS.reconcileEveryMs): boolean {
  return lastAt == null || now - lastAt >= everyMs;
}

// --- note metadata ------------------------------------------------------------

export interface NoteMeta {
  tmdbId: string;
  season: number | null;
  episode: number | null;
  updatedMs: number;
}

const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;
export function isPlausibleRkey(rkey: string): boolean {
  return RKEY_RE.test(rkey) && rkey !== "." && rkey !== "..";
}

/**
 * What the metadata index keeps of one at.stim.tv.note: the show, season
 * and episode and when it was last written. Never the text. Null for a
 * record without a usable tmdbId (or without text: nothing to show).
 */
export function noteMeta(value: unknown): NoteMeta | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.text !== "string" || !v.text.trim()) return null;
  const tmdbId = typeof v.tmdbId === "string" ? v.tmdbId : typeof v.tmdbId === "number" ? String(v.tmdbId) : "";
  if (!/^\d{1,10}$/.test(tmdbId)) return null;
  const int = (x: unknown) => (typeof x === "number" && Number.isInteger(x) && x >= 0 && x < 100_000 ? x : null);
  const when = Date.parse(typeof v.updatedAt === "string" ? v.updatedAt : typeof v.createdAt === "string" ? v.createdAt : "");
  return {
    tmdbId,
    season: int(v.season),
    episode: int(v.episode),
    updatedMs: Number.isFinite(when) ? when : 0,
  };
}

/** A note record's text, or null when it has none worth showing (capped like the lexicon). */
export function noteTextOf(value: unknown): string | null {
  const t = (value as { text?: unknown } | null)?.text;
  if (typeof t !== "string" || !t.trim()) return null;
  return t.length > 30_000 ? t.slice(0, 30_000) : t;
}

// --- render selection ---------------------------------------------------------

export interface MetaRow {
  did: string;
  rkey: string;
  season: number | null;
  episode: number | null;
  updatedMs: number;
}

/**
 * Which rows a render may show and which authors it may fetch for: rows
 * come newest first (the index query, already limited to the viewer's
 * current mutuals); `isMutual` re-checks each author at render time anyway
 * (belt and braces, so a stale query or cache can never show an unfollowed
 * author). Authors whose text is cached (`cached`) cost nothing; at most
 * `maxFetch` other authors are fetched, the rest of their rows skipped.
 * Returns at most `perPage` rows and whether more were available.
 */
export function selectForRender(
  rows: readonly MetaRow[],
  opts: {
    viewer: string;
    isMutual: (did: string) => boolean;
    cached: (did: string) => boolean;
    perPage?: number;
    maxFetch?: number;
  },
): { rows: MetaRow[]; fetch: string[]; more: boolean } {
  const perPage = opts.perPage ?? LIMITS.perPage;
  const maxFetch = opts.maxFetch ?? LIMITS.fetchAuthorsPerRender;
  const fetch: string[] = [];
  const out: MetaRow[] = [];
  const mutual = new Map<string, boolean>();
  let more = false;
  for (const r of rows) {
    if (r.did === opts.viewer) continue;
    let ok = mutual.get(r.did);
    if (ok === undefined) {
      ok = opts.isMutual(r.did);
      mutual.set(r.did, ok);
    }
    if (!ok) continue;
    if (out.length >= perPage) {
      more = true;
      break;
    }
    if (!opts.cached(r.did) && !fetch.includes(r.did)) {
      if (fetch.length >= maxFetch) continue;
      fetch.push(r.did);
    }
    out.push(r);
  }
  return { rows: out, fetch, more };
}

/** A small concurrency gate (server-wide remote fetches). */
export function createGate(max: number = LIMITS.concurrency) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      if (active >= max) await new Promise<void>((r) => waiting.push(r));
      active++;
      try {
        return await fn();
      } finally {
        active--;
        waiting.shift()?.();
      }
    },
    get active() {
      return active;
    },
  };
}
