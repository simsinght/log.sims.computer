/**
 * Reads of SOMEONE ELSE's public repo, for the other-person profile page and
 * the follow checks. Their DID document names their PDS, so every host here
 * is stranger-supplied, and every fetch goes through
 * src/lib/net/safeFetch.ts exactly as the Friends row's catch-up does
 * (https on the default port only, one DNS lookup, public addresses only,
 * the connection pinned to the vetted address, no redirects, a timeout and a
 * body cap). did:plc documents come only from the fixed plc.directory host.
 *
 * Bounded: one request per call, pages of at most 100 records, a page cap
 * per call, 5 s per request. Nothing is sent but the subject's own DID and
 * the collection (never who is asking). Errors carry a name and a status
 * only.
 */
import { guardedGetJson, vetUrl } from "@/lib/net/safeFetch";
import { isPlausibleDid } from "@/lib/friends/feed";
import { inRoot } from "@/lib/rootContext";
import { singleton } from "@/lib/singleton";
import { ttlCache } from "@/lib/ttlCache";

const PLC_DIRECTORY = "https://plc.directory";
const READ_TIMEOUT_MS = 5_000;
const MAX_BYTES = 1024 * 1024;
// DID → PDS (and the handle the document claims, unverified).
const DOC_TTL_MS = 10 * 60_000;
const DOC_CACHE_MAX = 500;

function fail(name: string, status?: number): Error {
  return Object.assign(new Error("request failed"), { name, status });
}

export interface DidDocInfo {
  pds: URL;
  /** The handle the document claims (alsoKnownAs). Not verified: callers check it resolves back. */
  claimedHandle: string | null;
}

const docs = singleton("__tvlogDidDocs", () => ttlCache<string, DidDocInfo>({ ttlMs: DOC_TTL_MS, max: DOC_CACHE_MAX }));

/** The account's PDS from its DID document, fetched through safeFetch. Throws when there is none. */
export async function didDocInfo(did: string): Promise<DidDocInfo> {
  if (!isPlausibleDid(did)) throw fail("UnsupportedDid");
  const hit = docs.get(did);
  if (hit) return hit;
  let doc: { service?: { id?: unknown; serviceEndpoint?: unknown }[]; alsoKnownAs?: unknown };
  if (did.startsWith("did:plc:")) {
    doc = (await inRoot(() =>
      guardedGetJson(`${PLC_DIRECTORY}/${did}`, { name: "DidResolve", timeoutMs: READ_TIMEOUT_MS }),
    )) as typeof doc;
  } else {
    const host = decodeURIComponent(did.slice("did:web:".length));
    if (host.includes(":") || host.includes("/")) throw fail("UnsafeHost");
    doc = (await inRoot(() =>
      guardedGetJson(`https://${host}/.well-known/did.json`, { name: "DidResolve", timeoutMs: READ_TIMEOUT_MS }),
    )) as typeof doc;
  }
  const svc = Array.isArray(doc?.service)
    ? doc.service.find((s) => typeof s?.id === "string" && s.id.endsWith("#atproto_pds"))
    : undefined;
  const endpoint = typeof svc?.serviceEndpoint === "string" ? svc.serviceEndpoint : "";
  // Its shape here; the address is vetted again when it is fetched.
  const u = vetUrl(endpoint);
  const aka = Array.isArray(doc?.alsoKnownAs)
    ? doc.alsoKnownAs.find((a): a is string => typeof a === "string" && a.startsWith("at://") && a.length < 260)
    : undefined;
  return docs.set(did, {
    pds: new URL(`https://${u.hostname.toLowerCase()}`),
    claimedHandle: aka ? aka.slice("at://".length).toLowerCase() : null,
  });
}

export interface RemoteRecord {
  rkey: string;
  value: Record<string, unknown>;
  /** The record's CID, when the PDS said (getPublicRecord). */
  cid?: string;
}

/**
 * Up to `maxPages` pages (≤ 100 each) of one collection of `did`'s public
 * repo, newest key first, from `opts.cursor` (the start when absent).
 * `complete` is false when there were more; `cursor` is then where the next
 * read starts.
 */
export async function listPublicRecords(
  did: string,
  collection: string,
  opts: { limit: number; maxPages: number; deadlineMs?: number; cursor?: string },
): Promise<{ records: RemoteRecord[]; complete: boolean; cursor?: string }> {
  const { pds } = await didDocInfo(did);
  const limit = Math.max(1, Math.min(100, opts.limit));
  const records: RemoteRecord[] = [];
  let cursor: string | undefined = opts.cursor;
  for (let page = 0; page < opts.maxPages; page++) {
    // Time-boxed walks (a long collection) stop with what they have.
    if (page > 0 && opts.deadlineMs !== undefined && Date.now() > opts.deadlineMs) break;
    const url = new URL("/xrpc/com.atproto.repo.listRecords", pds);
    url.searchParams.set("repo", did);
    url.searchParams.set("collection", collection);
    url.searchParams.set("limit", String(limit));
    if (cursor) url.searchParams.set("cursor", cursor);
    const body = (await inRoot(() =>
      guardedGetJson(url, { name: "PersonRead", timeoutMs: READ_TIMEOUT_MS, maxBytes: MAX_BYTES }),
    )) as { records?: unknown; cursor?: unknown };
    const list = Array.isArray(body?.records) ? body.records.slice(0, limit) : [];
    for (const r of list as { uri?: unknown; value?: unknown }[]) {
      if (typeof r?.uri !== "string" || typeof r.value !== "object" || r.value === null || Array.isArray(r.value)) continue;
      const parts = r.uri.split("/");
      // at://<did>/<collection>/<rkey>, and only this account's.
      if (parts.length !== 5 || parts[2] !== did || parts[3] !== collection || !parts[4]) continue;
      records.push({ rkey: parts[4], value: r.value as Record<string, unknown> });
    }
    cursor = typeof body?.cursor === "string" && body.cursor.length < 512 ? body.cursor : undefined;
    if (!cursor || list.length < limit) return { records, complete: true };
  }
  return { records, complete: false, cursor };
}

/** One record of `did`'s public repo, or null when there is none (a 400: RecordNotFound). */
export async function getPublicRecord(did: string, collection: string, rkey: string): Promise<RemoteRecord | null> {
  const { pds } = await didDocInfo(did);
  const url = new URL("/xrpc/com.atproto.repo.getRecord", pds);
  url.searchParams.set("repo", did);
  url.searchParams.set("collection", collection);
  url.searchParams.set("rkey", rkey);
  try {
    const body = (await inRoot(() =>
      guardedGetJson(url, { name: "PersonRead", timeoutMs: READ_TIMEOUT_MS, maxBytes: MAX_BYTES }),
    )) as { value?: unknown; cid?: unknown };
    const v = body?.value;
    const cid = typeof body?.cid === "string" && /^[a-z0-9]{8,120}$/i.test(body.cid) ? body.cid : undefined;
    return v && typeof v === "object" && !Array.isArray(v)
      ? { rkey, value: v as Record<string, unknown>, ...(cid ? { cid } : {}) }
      : null;
  } catch (err) {
    if ((err as { status?: number })?.status === 400) return null;
    throw err;
  }
}
