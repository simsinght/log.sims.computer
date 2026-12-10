/**
 * Handle / DID → DID, handle and PDS URL. Reachable unauthenticated (the
 * app-password sign-in resolves whatever handle is typed), so everything a
 * stranger chooses goes through the SSRF guard (@/lib/net/safeFetch): a
 * did:web host's /.well-known/did.json, and the PDS URL a DID document names
 * is vetted (https, default port, no IP literal or local name) before anyone
 * uses it. Fixed hosts (the bsky.social handle resolver, plc.directory) are
 * plain fetches with a timeout. Relative imports with .ts only, so the checks
 * load it under Node's strip-types (scripts/identity-check.ts).
 */
import { guardedGetJson, vetUrl } from "../net/safeFetch.ts";

const DEFAULT_RESOLVER = "https://bsky.social";
const PLC_DIRECTORY = "https://plc.directory";
const TIMEOUT_MS = 8_000;
const MAX_DOC_BYTES = 256 * 1024;

export interface ResolvedIdentity {
  did: string;
  handle: string | null;
  pdsUrl: string;
}

const DID_PLC = /^did:plc:[a-z2-7]{24}$/;
// did:web:<host>, the host percent-encoded; no port or path (both would let a
// stranger aim the request at more than a public https host's well-known path).
const DID_WEB = /^did:web:[a-zA-Z0-9.-]{1,253}$/;

function normalizeHandle(input: string): string {
  return input.trim().replace(/^@/, "").toLowerCase();
}

export interface IdentityDeps {
  /** Fixed-host GETs (bsky.social, plc.directory). Default: fetch with a timeout. */
  fetchJson?: (url: string) => Promise<{ status: number; body: unknown }>;
  /** Stranger-host GETs (did:web). Default: guardedGetJson. */
  guardedJson?: (url: string) => Promise<unknown>;
}

async function fixedHostJson(url: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
    redirect: "error",
  });
  const text = await res.text();
  if (text.length > MAX_DOC_BYTES) return { status: 502, body: null };
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: null };
  }
}

const defaults: Required<IdentityDeps> = {
  fetchJson: fixedHostJson,
  guardedJson: (url) => guardedGetJson(url, { name: "DidResolve", timeoutMs: TIMEOUT_MS, maxBytes: MAX_DOC_BYTES }),
};

async function resolveHandleToDid(handle: string, deps: Required<IdentityDeps>): Promise<string> {
  const url = new URL("/xrpc/com.atproto.identity.resolveHandle", DEFAULT_RESOLVER);
  url.searchParams.set("handle", handle);
  const { status, body } = await deps.fetchJson(url.toString());
  const did = (body as { did?: unknown } | null)?.did;
  if (status !== 200 || typeof did !== "string" || !did.startsWith("did:")) {
    throw new Error(`Could not resolve handle "${handle}"`);
  }
  return did;
}

/** The DID document (unvalidated JSON). did:plc and did:web only. */
async function fetchDidDocument(did: string, deps: Required<IdentityDeps>): Promise<unknown> {
  if (DID_PLC.test(did)) {
    const { status, body } = await deps.fetchJson(`${PLC_DIRECTORY}/${did}`);
    if (status !== 200) throw new Error(`Could not resolve DID document for ${did}`);
    return body;
  }
  if (DID_WEB.test(did)) {
    const host = did.slice("did:web:".length).toLowerCase();
    try {
      return await deps.guardedJson(`https://${host}/.well-known/did.json`);
    } catch {
      throw new Error(`Could not resolve DID document for ${did}`);
    }
  }
  throw new Error(`Unsupported DID: ${did}`);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The #atproto_pds endpoint, vetted (https, default port, public-looking name). */
export function pdsFromDoc(doc: unknown, did: string): string {
  if (!isObj(doc) || doc.id !== did) throw new Error("DID document does not match the DID");
  const services = Array.isArray(doc.service) ? doc.service : [];
  const svc = services.find(
    (s) => isObj(s) && typeof s.id === "string" && (s.id === "#atproto_pds" || s.id === `${did}#atproto_pds`),
  ) as Record<string, unknown> | undefined;
  const endpoint = typeof svc?.serviceEndpoint === "string" ? svc.serviceEndpoint : "";
  if (!endpoint) throw new Error("No PDS endpoint found in DID document");
  try {
    vetUrl(endpoint);
  } catch {
    throw new Error("The DID document's PDS endpoint is not a public https URL");
  }
  return endpoint.replace(/\/+$/, "");
}

export function handleFromDoc(doc: unknown): string | null {
  if (!isObj(doc) || !Array.isArray(doc.alsoKnownAs)) return null;
  const aka = doc.alsoKnownAs.find((a): a is string => typeof a === "string" && a.startsWith("at://"));
  return aka ? aka.slice("at://".length) : null;
}

export async function resolveIdentity(input: string, deps: IdentityDeps = {}): Promise<ResolvedIdentity> {
  const d = { ...defaults, ...deps };
  const trimmed = input.trim();
  const did = trimmed.startsWith("did:") ? trimmed : await resolveHandleToDid(normalizeHandle(trimmed), d);
  const doc = await fetchDidDocument(did, d);
  return {
    did,
    handle: handleFromDoc(doc),
    pdsUrl: pdsFromDoc(doc, did),
  };
}
