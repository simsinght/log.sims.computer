/**
 * Who a /profile/<actor> URL names: a handle or a DID → the account's DID,
 * its verified handle, display name and avatar.
 *
 * The name and avatar come from the public Bluesky AppView
 * (app.bsky.actor.getProfile, unauthenticated, the same host the Friends row
 * reads profiles from), which also only reports a handle that resolves back
 * to the DID. An account the AppView doesn't know is looked up the atproto
 * way: a handle through the same host's resolveHandle, a DID through its DID
 * document (fetched through safeFetch, ./remote.ts), whose claimed handle is
 * used only if it resolves back to the DID. What is sent: the subject's
 * handle or DID, never who is asking.
 *
 * Cached in memory for 10 minutes (a miss for one minute), bounded.
 */
import { FOLLOWS_API } from "@/lib/tiers/limits";
import { deriveProfile, isPlausibleDid } from "@/lib/friends/feed";
import { didDocInfo } from "./remote";
import { inRoot } from "@/lib/rootContext";
import { singleton } from "@/lib/singleton";

export interface Actor {
  did: string;
  /** A verified handle, or null when none resolves back to the DID. */
  handle: string | null;
  displayName: string | null;
  /** A cdn.bsky.app avatar URL, or null. */
  avatar: string | null;
}

const TIMEOUT_MS = 4_000;
const TTL_MS = 10 * 60_000;
const MISS_TTL_MS = 60_000;
const CACHE_MAX = 1_000;

const HANDLE_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The route segment as an actor: a lower-cased handle (no "@") or a DID; null when it is neither. */
export function parseActor(raw: string): string | null {
  let s: string;
  try {
    s = decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
  s = s.replace(/^@/, "");
  if (s.startsWith("did:")) return isPlausibleDid(s) ? s : null;
  s = s.toLowerCase();
  return HANDLE_RE.test(s) ? s : null;
}

async function getJson(url: URL): Promise<{ status: number; body: unknown }> {
  const res = await inRoot(() =>
    fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    }),
  );
  const text = await res.text();
  if (text.length > 256 * 1024) return { status: 502, body: null };
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: null };
  }
}

async function resolveHandle(handle: string): Promise<string | null> {
  const url = new URL("/xrpc/com.atproto.identity.resolveHandle", FOLLOWS_API);
  url.searchParams.set("handle", handle);
  const { status, body } = await getJson(url);
  const did = (body as { did?: unknown } | null)?.did;
  return status === 200 && isPlausibleDid(did) ? did : null;
}

// A plain Map, not ttlCache: one eviction can make room for up to three
// keys (input, DID, handle), and the TTL depends on hit or miss.
const cache = singleton("__tvlogActors", () => new Map<string, { at: number; actor: Actor | null }>());

function remember(key: string, actor: Actor | null): Actor | null {
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
  cache.set(key, { at: Date.now(), actor });
  if (actor) {
    cache.set(actor.did, { at: Date.now(), actor });
    if (actor.handle) cache.set(actor.handle, { at: Date.now(), actor });
  }
  return actor;
}

/** True when resolveActor(input) would answer from its cache (no request). */
export function actorCached(input: string): boolean {
  const hit = cache.get(input);
  return Boolean(hit && Date.now() - hit.at < (hit.actor ? TTL_MS : MISS_TTL_MS));
}

/**
 * The account `input` (a parsed actor: handle or DID) names, or null when
 * there is none (unknown handle, DID without a document). Throws only when
 * the lookups themselves failed (network), so the page can say so rather
 * than "not found".
 */
export async function resolveActor(input: string): Promise<Actor | null> {
  const hit = cache.get(input);
  if (hit && Date.now() - hit.at < (hit.actor ? TTL_MS : MISS_TTL_MS)) return hit.actor;

  const url = new URL("/xrpc/app.bsky.actor.getProfile", FOLLOWS_API);
  url.searchParams.set("actor", input);
  const { status, body } = await getJson(url);
  if (status === 200) {
    const p = deriveProfile(body);
    if (p && (input.startsWith("did:") ? p.did === input : true)) {
      return remember(input, { did: p.did, handle: p.handle, displayName: p.displayName, avatar: p.avatar });
    }
  } else if (status !== 400) {
    throw Object.assign(new Error("request failed"), { name: "ProfileLookup", status });
  }

  // Not on the Bluesky AppView: plain atproto resolution.
  let did: string | null;
  if (input.startsWith("did:")) did = input;
  else did = await resolveHandle(input);
  if (!did) return remember(input, null);
  let claimed: string | null;
  try {
    claimed = (await didDocInfo(did)).claimedHandle;
  } catch (err) {
    const s = (err as { status?: number })?.status;
    if (s === 404 || s === 410) return remember(input, null);
    throw err;
  }
  let handle: string | null = null;
  // Both ways: the handle names the DID, and the DID's document claims it.
  if (!input.startsWith("did:")) handle = claimed === input ? input : null;
  else if (claimed && HANDLE_RE.test(claimed) && (await resolveHandle(claimed)) === did) handle = claimed;
  return remember(input, { did, handle, displayName: null, avatar: null });
}
