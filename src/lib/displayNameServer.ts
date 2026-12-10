/**
 * tvlog display names on the server: the signed-in owner's (read for their
 * own pages, written from Settings) and other people's (the members
 * directory). The pure rules are ./displayName.ts.
 *
 * Where a name comes from:
 *  - the appview index, for an account whose settings record it reads
 *    (signed in here, backfilled since schema v10): network_profiles'
 *    tv_display_name, kept by the record's derive and by write-through on
 *    the owner's own save, so the owner sees a change at once;
 *  - otherwise, for the owner: ONE getRecord of their own settings record
 *    (their PDS, their session), cached here for a few minutes and replaced
 *    on save; for anyone else: the directory's last read of their record
 *    (friends/core.ts, through safeFetch), queued when never read.
 *
 * The write is merge-safe: the current record is read, displayName set or
 * removed, every other field kept, and the put is a compare-and-swap on the
 * CID that was read (retried once on a concurrent change).
 */
import type { Agent } from "@atproto/api";
import { PUBLIC_REPO, getRecord, putRecord } from "@/lib/atproto/write";
import { SETTINGS_COLLECTION, SETTINGS_RKEY } from "@/lib/atproto/diaryMode";
import { getStore } from "@/lib/appview/service";
import { wantTvName } from "@/lib/friends/server";
import { cleanDisplayName } from "@/lib/displayName";
import { singleton } from "@/lib/singleton";
import { ttlCache } from "@/lib/ttlCache";

const OWN_TTL_MS = 5 * 60_000;
const OWN_CACHE_MAX = 500;

const own = singleton("__tvlogOwnNames", () => ttlCache<string, string | null>({ ttlMs: OWN_TTL_MS, max: OWN_CACHE_MAX }));

/** The index's answer for `did`: known (its settings are indexed) or not. */
function fromIndex(did: string): { known: true; name: string | null } | { known: false; name: string | null; checked: boolean } {
  const store = getStore();
  if (!store) return { known: false, name: null, checked: false };
  try {
    const acct = store.getAccount(did);
    const p = store.networkProfiles([did]).get(did);
    if (acct?.settingsIndexedAt != null) return { known: true, name: p?.tvDisplayName ?? null };
    return { known: false, name: p?.tvDisplayName ?? null, checked: p?.tvCheckedAt != null };
  } catch {
    return { known: false, name: null, checked: false };
  }
}

/** The owner's tvlog display name, or null for none (Bluesky's is shown). Never throws. */
export async function ownDisplayName(agent: Agent & { did: string }): Promise<string | null> {
  const idx = fromIndex(agent.did);
  if (idx.known) return idx.name;
  const hit = own.get(agent.did);
  if (hit !== undefined) return hit;
  try {
    const rec = await getRecord(agent, PUBLIC_REPO, { repo: agent.did, collection: SETTINGS_COLLECTION, rkey: SETTINGS_RKEY });
    return own.set(agent.did, cleanDisplayName(rec?.value.displayName));
  } catch {
    // The last name read, however old: better than Bluesky's for a blip.
    return own.peek(agent.did) ?? null;
  }
}

/**
 * Someone else's tvlog display name from the directory, or null. A member
 * whose record was never read gets it read in the background (shown on a
 * later visit). Never throws.
 */
export function memberDisplayName(did: string): string | null {
  const idx = fromIndex(did);
  if (idx.known) return idx.name;
  if (!idx.checked) {
    try {
      if (getStore()?.isMember(did)) wantTvName(did);
    } catch {
      // only a later visit's name
    }
  }
  return idx.name;
}

/**
 * The tvlog display name the index already holds for `did`, or null; never
 * queues a read (link previews: a signed-out request must not cause work).
 */
export function indexedDisplayName(did: string): string | null {
  return fromIndex(did).name;
}

function isSwapError(err: unknown): boolean {
  const e = err as { error?: unknown; message?: unknown };
  return e?.error === "InvalidSwap" || (typeof e?.message === "string" && /InvalidSwap/i.test(e.message));
}

/**
 * Sets (or with null, removes) displayName in the owner's settings record,
 * keeping every other field. Returns the name now in effect.
 */
export async function writeOwnDisplayName(agent: Agent & { did: string }, name: string | null): Promise<string | null> {
  for (let attempt = 0; ; attempt++) {
    const existing = await getRecord(agent, PUBLIC_REPO, { repo: agent.did, collection: SETTINGS_COLLECTION, rkey: SETTINGS_RKEY });
    const record: Record<string, unknown> = { ...(existing?.value ?? {}), $type: SETTINGS_COLLECTION };
    if (name === null) delete record.displayName;
    else record.displayName = name;
    try {
      await putRecord(agent, PUBLIC_REPO, {
        repo: agent.did,
        collection: SETTINGS_COLLECTION,
        rkey: SETTINGS_RKEY,
        record,
        validate: false,
        swapRecord: existing ? existing.cid || undefined : null,
      });
      own.set(agent.did, name);
      return name;
    } catch (err) {
      if (attempt === 0 && isSwapError(err)) continue;
      throw err;
    }
  }
}
