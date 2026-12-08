/**
 * The app's friend/guest tiers: ./core.ts wired to the data dir, the public
 * Bluesky AppView, the appview's account list and the signed-in session.
 * One instance per process (on globalThis, like the TMDB cache), loaded on
 * first use and started from instrumentation.ts.
 *
 * The tier is computed from the DID on every check (a Set lookup), never
 * stored in the session, so someone the owner follows gets friend treatment
 * on the first request after the next refresh, without signing in again.
 */
import fs from "node:fs";
import path from "node:path";
import { dataDir, readJsonFile, writeFileAtomic } from "@/lib/durableStore";
import { getSession } from "@/lib/session";
import { getStore } from "@/lib/appview/service";
import {
  createTiers,
  type Admission,
  type FollowsPage,
  type Tier,
  type TierFiles,
  type Tiers,
} from "./core";
import { createTokenBuckets } from "./bucket";
import {
  FOLLOWS_API,
  FOLLOWS_FETCH_TIMEOUT_MS,
  FOLLOWS_MAX_PAGES,
  FOLLOWS_PAGE_SIZE,
  FOLLOWS_REFRESH_MS,
  FOLLOWS_SIGNIN_REFRESH_MIN_GAP_MS,
  FOLLOWS_SIGNIN_WAIT_MS,
  GUEST_CEILING,
  GUEST_PROFILE_READS_PER_MIN,
  GUEST_TMDB_BURST,
  GUEST_TMDB_PER_MINUTE,
  OVERRIDES_CHECK_MS,
  OVERRIDE_HANDLE_TTL_MS,
  OWNER_DID,
  TEST_GUEST_DIDS,
} from "./limits";

export type { Admission, Tier };
export { CLOSED_MESSAGE, SLOW_DOWN_MESSAGE } from "./messages";

// Outbound calls run in the server's root async context (captured in
// instrumentation.ts), not inside whichever render triggered the refresh.
function inRoot<R>(fn: () => R): R {
  const root = (globalThis as { __tvlogRootContext?: <T>(f: () => T) => T }).__tvlogRootContext;
  return root ? root(fn) : fn();
}

async function getJson(url: URL): Promise<unknown> {
  const res = await inRoot(() =>
    fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(FOLLOWS_FETCH_TIMEOUT_MS),
      cache: "no-store",
    }),
  );
  if (!res.ok) throw Object.assign(new Error("request failed"), { name: "FollowsError", status: res.status });
  return res.json();
}

/** One page of the OWNER's public follows. Nothing about any user is sent. */
async function fetchFollowsPage(cursor: string | undefined): Promise<FollowsPage> {
  const url = new URL("/xrpc/app.bsky.graph.getFollows", FOLLOWS_API);
  url.searchParams.set("actor", OWNER_DID);
  url.searchParams.set("limit", String(FOLLOWS_PAGE_SIZE));
  if (cursor) url.searchParams.set("cursor", cursor);
  const body = (await getJson(url)) as { follows?: { did?: unknown }[]; cursor?: unknown };
  return {
    dids: (body.follows ?? []).map((f) => f?.did).filter((d): d is string => typeof d === "string"),
    cursor: typeof body.cursor === "string" ? body.cursor : undefined,
  };
}

/** A handle the owner typed into friends.json, resolved to its DID. */
async function resolveHandle(handle: string): Promise<string | null> {
  const url = new URL("/xrpc/com.atproto.identity.resolveHandle", FOLLOWS_API);
  url.searchParams.set("handle", handle);
  try {
    const body = (await getJson(url)) as { did?: unknown };
    return typeof body.did === "string" ? body.did : null;
  } catch {
    return null;
  }
}

/** The tier files in TVLOG_DATA_DIR (0600, atomic writes), or null in memory mode. */
function dataDirFiles(): TierFiles | null {
  const dir = dataDir();
  if (!dir) return null;
  const at = (name: string) => path.join(dir, name);
  return {
    readJson: <T>(name: string) => readJsonFile<T>(at(name)),
    writeJson: (name, value) => writeFileAtomic(at(name), JSON.stringify(value)),
    stamp: (name) => {
      try {
        const st = fs.statSync(at(name));
        return `${st.mtimeMs}:${st.size}`;
      } catch {
        return "absent";
      }
    },
    readText: (name) => fs.readFileSync(at(name), "utf8"),
  };
}

const g = globalThis as unknown as {
  __tvlogTiers?: Tiers;
  __tvlogGuestLookups?: ReturnType<typeof createTokenBuckets>;
  __tvlogGuestProfileReads?: ReturnType<typeof createTokenBuckets>;
};

export function tiers(): Tiers {
  if (g.__tvlogTiers) return g.__tvlogTiers;
  g.__tvlogTiers = createTiers({
    files: dataDirFiles(),
    ownerDid: OWNER_DID,
    fetchFollowsPage,
    resolveHandle,
    seedSeen: () => getStore()?.listAccounts().map((a) => a.did) ?? [],
    guestCeiling: GUEST_CEILING,
    testGuests: TEST_GUEST_DIDS,
    refreshMs: FOLLOWS_REFRESH_MS,
    signinRefreshGapMs: FOLLOWS_SIGNIN_REFRESH_MIN_GAP_MS,
    signinWaitMs: FOLLOWS_SIGNIN_WAIT_MS,
    maxPages: FOLLOWS_MAX_PAGES,
    overridesCheckMs: OVERRIDES_CHECK_MS,
    handleTtlMs: OVERRIDE_HANDLE_TTL_MS,
  });
  return g.__tvlogTiers;
}

function guestLookups() {
  return (g.__tvlogGuestLookups ??= createTokenBuckets({
    capacity: GUEST_TMDB_BURST,
    perMinute: GUEST_TMDB_PER_MINUTE,
  }));
}

/** Server start: load the cache and overrides, and refresh the list once. */
export function startTiers(): void {
  const t = tiers();
  t.checkOverrides(true);
  void t.refresh();
}

/** The tier of a signed-in DID, from the cached list. */
export function tierFor(did: string, handle?: string | null): Tier {
  return tiers().tierOf(did, handle);
}

/** The signed-in session's DID and tier, or null (signed out, or no request). */
export async function currentTier(): Promise<{ did: string; tier: Tier } | null> {
  let did: string | undefined;
  let handle: string | undefined;
  try {
    const s = await getSession();
    did = s.did;
    handle = s.handle;
  } catch (err) {
    // Next's own control-flow errors (they carry a digest) must propagate;
    // anything else means there is no request here (a background job).
    if ((err as { digest?: unknown })?.digest !== undefined) throw err;
    return null;
  }
  if (!did) return null;
  const t = tiers();
  // Sessions from before the tiers existed count toward the guest total too.
  t.noteSeen(did);
  return { did, tier: t.tierOf(did, handle) };
}

/**
 * One interactive TMDB lookup that will reach TMDB (a cache miss or a
 * search) for the current request: false when a guest has used up their
 * bucket. Friends, signed-out callers and background work always pass.
 */
export async function takeGuestLookup(): Promise<boolean> {
  const who = await currentTier();
  if (!who || who.tier !== "guest") return true;
  return guestLookups().take(who.did);
}

/**
 * One remote profile read (someone else's PDS, src/lib/social/person.ts) for
 * the current request: false when a guest has used up their allowance for
 * the minute. Friends and background work always pass.
 */
export async function takeGuestProfileRead(): Promise<boolean> {
  const who = await currentTier();
  if (!who || who.tier !== "guest") return true;
  g.__tvlogGuestProfileReads ??= createTokenBuckets({
    capacity: GUEST_PROFILE_READS_PER_MIN,
    perMinute: GUEST_PROFILE_READS_PER_MIN,
  });
  return g.__tvlogGuestProfileReads.take(who.did);
}

/** Non-identifying counts for /api/healthz. */
export function tiersHealth() {
  return tiers().summary();
}
