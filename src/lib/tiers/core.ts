/**
 * Who is a friend, and whether a new guest may sign in. The mechanism only:
 * the network calls, the data directory and the clock are injected, so
 * scripts/tiers-check.mjs runs it with a stubbed follow list and a fake clock.
 * The app's wiring (session, env, appview seed) is ./server.ts.
 *
 * Three inputs decide a DID's tier, in this order:
 *   1. the owner (OWNER_DID) is always a friend;
 *   2. friends.json in the data dir: `deny` wins over `allow`, entries are DIDs
 *      or handles (handles are resolved to DIDs in the background; until one
 *      resolves, an `allow` handle grants nothing and a `deny` handle still
 *      matches the signed-in handle);
 *   3. the owner's Bluesky follows, cached in friends-cache.json (DIDs only).
 * Anything else is a guest. Fails safe: no list and no cache means unknown
 * accounts are guests.
 *
 * Accounts that have signed in are remembered (accounts-seen.json, DIDs and a
 * first-seen time) so the guest ceiling can tell a returning guest from a new
 * one. Guests counted = seen accounts that aren't friends right now, minus
 * test accounts (deps.testGuests): those are guests for everything else, but
 * hold no place and are let in past the ceiling.
 *
 * Privacy: logs counts and error codes only, never a DID or handle. The only
 * outside calls are the injected fetchers (the owner's follow list, and the
 * handles the owner typed into friends.json).
 *
 * Erasable TS, no imports (Node strip-types); file access is injected too.
 */

export type Tier = "friend" | "guest";
export type Admission = "friend" | "returning" | "new" | "refused";

export interface FollowsPage {
  dids: string[];
  cursor?: string;
}

/** The data dir's files, by name; ./server.ts backs them with durableStore. */
export interface TierFiles {
  /** A machine-written JSON file, or undefined when absent/unreadable. */
  readJson<T>(name: string): T | undefined;
  /** Replaces a file atomically. Throws on failure. */
  writeJson(name: string, value: unknown): void;
  /** Changes whenever the file does: "absent", or e.g. mtime + size. */
  stamp(name: string): string;
  /** A hand-edited file's text. Throws when unreadable. */
  readText(name: string): string;
}

export interface TierDeps {
  /** The data dir's files; null keeps everything in memory. */
  files: TierFiles | null;
  ownerDid: string;
  /** One page of the owner's follows. Throws on failure. */
  fetchFollowsPage: (cursor: string | undefined) => Promise<FollowsPage>;
  /** A handle from friends.json to its DID, or null when it doesn't resolve. */
  resolveHandle: (handle: string) => Promise<string | null>;
  /** Accounts known to have signed in before this feature (first run only). */
  seedSeen?: () => string[];
  guestCeiling: number;
  /** Test accounts: still guests, but never counted against guestCeiling. */
  testGuests?: readonly string[];
  refreshMs: number;
  /** Retry delay after a failed refresh (capped at refreshMs). */
  retryMs?: number;
  signinRefreshGapMs: number;
  signinWaitMs: number;
  maxPages: number;
  overridesCheckMs: number;
  handleTtlMs: number;
  now?: () => number;
  log?: (level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;
}

export const CACHE_FILE = "friends-cache.json";
export const OVERRIDES_FILE = "friends.json";
export const SEEN_FILE = "accounts-seen.json";

interface CacheFile {
  fetchedAt: number;
  dids: string[];
}

interface Overrides {
  allowDids: Set<string>;
  denyDids: Set<string>;
  allowHandles: Set<string>;
  denyHandles: Set<string>;
}

function emptyOverrides(): Overrides {
  return { allowDids: new Set(), denyDids: new Set(), allowHandles: new Set(), denyHandles: new Set() };
}

function normHandle(s: string): string {
  return s.trim().replace(/^@/, "").toLowerCase();
}

function isDid(s: string): boolean {
  return /^did:[a-z]+:[A-Za-z0-9._:%-]+$/.test(s);
}

function errCode(err: unknown): string {
  const e = err as { code?: string; name?: string; status?: number };
  return [e?.name, e?.code, e?.status].filter((x) => x !== undefined && x !== "").join(":") || "unknown";
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Parses friends.json text. Throws on invalid JSON or shape (caller keeps the old copy). */
export function parseOverrides(text: string): Overrides {
  const data = JSON.parse(text) as { allow?: unknown; deny?: unknown };
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("not an object");
  const out = emptyOverrides();
  const take = (list: unknown, dids: Set<string>, handles: Set<string>) => {
    if (list === undefined) return;
    if (!Array.isArray(list)) throw new Error("allow/deny must be arrays");
    for (const raw of list) {
      if (typeof raw !== "string" || !raw.trim()) continue;
      const v = raw.trim();
      if (v.startsWith("did:")) {
        if (isDid(v)) dids.add(v);
      } else {
        const h = normHandle(v);
        if (/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(h)) handles.add(h);
      }
    }
  };
  take(data.allow, out.allowDids, out.allowHandles);
  take(data.deny, out.denyDids, out.denyHandles);
  return out;
}

export function createTiers(deps: TierDeps) {
  const now = deps.now ?? Date.now;
  const log =
    deps.log ??
    ((level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) =>
      console[level](`[tiers] ${msg}`, fields ?? ""));
  const files = deps.files;
  const retryMs = Math.min(deps.retryMs ?? 5 * 60_000, deps.refreshMs);

  // --- the follow list --------------------------------------------------------
  let follows: Set<string> | null = null;
  let followsFetchedAt = 0;
  let nextRefreshAt = 0;
  let lastSigninRefreshAt = -Infinity;
  let refreshing: Promise<boolean> | null = null;
  let lastRefreshOk: boolean | null = null;

  if (files) {
    const c = files.readJson<CacheFile>(CACHE_FILE);
    if (c && Array.isArray(c.dids) && typeof c.fetchedAt === "number") {
      follows = new Set(c.dids.filter((d) => typeof d === "string" && isDid(d)));
      followsFetchedAt = c.fetchedAt;
      nextRefreshAt = c.fetchedAt + deps.refreshMs;
    }
  }

  /** Re-reads the owner's follow list. Never throws; false keeps the old list. */
  function refresh(): Promise<boolean> {
    if (refreshing) return refreshing;
    refreshing = (async (): Promise<boolean> => {
      try {
        const dids = new Set<string>();
        let cursor: string | undefined;
        let pages = 0;
        do {
          const page = await deps.fetchFollowsPage(cursor);
          for (const d of page.dids) if (typeof d === "string" && isDid(d)) dids.add(d);
          cursor = page.cursor || undefined;
          pages++;
        } while (cursor && pages < deps.maxPages);
        if (cursor) log("warn", "follow list longer than the page ceiling; using what was read", { pages });
        follows = dids;
        followsFetchedAt = now();
        nextRefreshAt = followsFetchedAt + deps.refreshMs;
        lastRefreshOk = true;
        if (files) {
          try {
            files.writeJson(CACHE_FILE, { fetchedAt: followsFetchedAt, dids: [...dids] });
          } catch (err) {
            log("error", "could not write the follow-list cache", { error: errCode(err) });
          }
        }
        log("info", "follow list refreshed", { friends: dids.size });
        return true;
      } catch (err) {
        nextRefreshAt = now() + retryMs;
        lastRefreshOk = false;
        log("warn", follows ? "follow list refresh failed; keeping the cached list" : "follow list unavailable; unknown accounts are guests", {
          error: errCode(err),
        });
        return false;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  function refreshIfDue(): void {
    if (!refreshing && now() >= nextRefreshAt) void refresh();
  }

  // --- friends.json -----------------------------------------------------------
  let overrides = emptyOverrides();
  let overridesStamp = "";
  let overridesCheckedAt = -Infinity;
  const resolved = new Map<string, { did: string | null; at: number }>();
  let resolving = false;
  function checkOverrides(force = false): void {
    if (!files) return;
    const t = now();
    if (!force && t - overridesCheckedAt < deps.overridesCheckMs) return;
    overridesCheckedAt = t;
    let stamp = "absent";
    try {
      stamp = files.stamp(OVERRIDES_FILE);
    } catch {
      stamp = "absent";
    }
    if (stamp === overridesStamp) {
      void resolveHandles();
      return;
    }
    overridesStamp = stamp;
    if (stamp === "absent") {
      overrides = emptyOverrides();
      resolved.clear();
      return;
    }
    try {
      overrides = parseOverrides(files.readText(OVERRIDES_FILE));
      for (const h of [...resolved.keys()]) {
        if (!overrides.allowHandles.has(h) && !overrides.denyHandles.has(h)) resolved.delete(h);
      }
      log("info", "friends.json loaded", {
        allow: overrides.allowDids.size + overrides.allowHandles.size,
        deny: overrides.denyDids.size + overrides.denyHandles.size,
      });
    } catch (err) {
      // Hand-edited: keep the last good copy and leave the file alone.
      log("warn", "friends.json could not be read; keeping the previous overrides", { error: errCode(err) });
    }
    void resolveHandles();
  }

  async function resolveHandles(): Promise<void> {
    if (resolving) return;
    const due = [...overrides.allowHandles, ...overrides.denyHandles].filter((h) => {
      const r = resolved.get(h);
      return !r || now() - r.at > deps.handleTtlMs;
    });
    if (due.length === 0) return;
    resolving = true;
    try {
      for (const h of due) {
        let did: string | null = null;
        try {
          did = await deps.resolveHandle(h);
        } catch {
          did = null;
        }
        // A failed re-resolve keeps the earlier answer rather than dropping it.
        const prev = resolved.get(h);
        resolved.set(h, { did: did ?? prev?.did ?? null, at: now() });
      }
    } finally {
      resolving = false;
    }
  }

  function handleDid(h: string): string | null {
    return resolved.get(h)?.did ?? null;
  }

  function denied(did: string, handle?: string | null): boolean {
    if (overrides.denyDids.has(did)) return true;
    if (handle && overrides.denyHandles.has(normHandle(handle))) return true;
    for (const h of overrides.denyHandles) if (handleDid(h) === did) return true;
    return false;
  }

  function allowed(did: string): boolean {
    if (overrides.allowDids.has(did)) return true;
    for (const h of overrides.allowHandles) if (handleDid(h) === did) return true;
    return false;
  }

  // --- the decision -------------------------------------------------------------

  function friendNow(did: string, handle?: string | null): boolean {
    if (did === deps.ownerDid) return true;
    if (denied(did, handle)) return false;
    if (allowed(did)) return true;
    return follows?.has(did) ?? false;
  }

  /** The tier, from what is cached right now (kicks background refreshes). */
  function tierOf(did: string, handle?: string | null): Tier {
    checkOverrides();
    refreshIfDue();
    return friendNow(did, handle) ? "friend" : "guest";
  }

  // --- accounts that have signed in ---------------------------------------------
  const seen = new Map<string, number>();
  {
    const data = files?.readJson<Record<string, number>>(SEEN_FILE);
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const [k, v] of Object.entries(data)) if (isDid(k)) seen.set(k, typeof v === "number" ? v : 0);
    } else if (deps.seedSeen) {
      // First run: everyone the appview already knows has signed in before.
      try {
        for (const d of deps.seedSeen()) if (isDid(d)) seen.set(d, now());
        if (seen.size) flushSeen();
      } catch (err) {
        log("warn", "could not seed signed-in accounts", { error: errCode(err) });
      }
    }
  }

  function flushSeen(): void {
    if (!files) return;
    try {
      files.writeJson(SEEN_FILE, Object.fromEntries(seen));
    } catch (err) {
      log("error", "could not write signed-in accounts", { error: errCode(err) });
    }
  }

  function noteSeen(did: string): void {
    if (seen.has(did)) return;
    seen.set(did, now());
    flushSeen();
  }

  const testGuests = new Set(deps.testGuests ?? []);

  /** Seen guests that hold a place under the ceiling (test accounts don't). */
  function guestCount(): number {
    let n = 0;
    for (const d of seen.keys()) if (!testGuests.has(d) && !friendNow(d)) n++;
    return n;
  }

  /** Seen test accounts that are guests right now (counted apart). */
  function testGuestCount(): number {
    let n = 0;
    for (const d of testGuests) if (seen.has(d) && !friendNow(d)) n++;
    return n;
  }

  /** May this DID sign in? Read-only (the login route's early check). */
  function admission(did: string, handle?: string | null): Admission {
    if (tierOf(did, handle) === "friend") return "friend";
    if (seen.has(did)) return "returning";
    if (testGuests.has(did)) return "new";
    return guestCount() < deps.guestCeiling ? "new" : "refused";
  }

  /**
   * The authoritative check at the end of sign-in: decides and, when let in,
   * records the account — synchronously, so two sign-ins can't both take the
   * last guest place.
   */
  function admitSignIn(did: string, handle?: string | null): Admission {
    const a = admission(did, handle);
    if (a !== "refused") noteSeen(did);
    return a;
  }

  /**
   * Before deciding on an account that isn't a friend yet: refresh the follow
   * list (the owner may just have followed them), at most once per
   * signinRefreshGapMs, waiting at most signinWaitMs.
   */
  async function refreshForSignIn(did: string, handle?: string | null): Promise<void> {
    checkOverrides(true);
    if (friendNow(did, handle)) return;
    if (now() - lastSigninRefreshAt < deps.signinRefreshGapMs) return;
    lastSigninRefreshAt = now();
    await Promise.race([refresh(), sleep(deps.signinWaitMs)]);
  }

  function summary() {
    checkOverrides();
    refreshIfDue();
    return {
      friendsCached: follows?.size ?? 0,
      friendList: follows === null ? ("none" as const) : lastRefreshOk === false ? ("stale" as const) : ("ok" as const),
      friendListAgeMin: follows === null ? null : Math.floor((now() - followsFetchedAt) / 60_000),
      guestsSignedIn: guestCount(),
      guestCeiling: deps.guestCeiling,
      testGuestsSignedIn: testGuestCount(),
    };
  }

  return {
    tierOf,
    admission,
    admitSignIn,
    /** Has this DID signed in here before (accounts-seen.json)? Read-only. */
    hasSeen: (did: string) => seen.has(did),
    /**
     * Is there a guest place left for an account tvlog has never seen? Read
     * only. "Create an account" asks before sending someone to a provider:
     * a brand-new account is always a new guest (the owner can't follow it
     * yet), so with no place left it would be refused after signing up.
     */
    acceptingNewGuests: () => guestCount() < deps.guestCeiling,
    noteSeen,
    refresh,
    refreshForSignIn,
    checkOverrides,
    summary,
    /** Tests: settle background handle resolution. */
    _resolveHandles: resolveHandles,
  };
}

export type Tiers = ReturnType<typeof createTiers>;
