/**
 * "Does this PDS support permissioned spaces?" without a token, for Settings
 * to decide whether to offer private notes at all.
 *
 * There is no metadata signal: `scopes_supported` is the same on servers with
 * and without spaces, and describeServer has no field for it. What does work
 * is calling getSpace with a deliberately invalid space-ref: a spaces server
 * validates the params before anything else and answers
 *   400 {"error":"InvalidRequest","message":"Invalid com.atproto.space.getSpace
 *        params: Invalid space-ref (got \"x\")"}
 * while a server without the method answers 400 "No service configured for
 * com.atproto.space.getSpace" (the reference PDS's proxy fallback), 404/501,
 * or MethodNotImplemented. Anything else (401 AuthMissing from a PDS that
 * auth-gates before routing, a network error, a 5xx) can't be told apart and
 * is "unknown": Settings still offers Private notes, and the consent
 * plus the authenticated probe (detectSpacesCapability) decide.
 *
 * Standalone-loadable (one relative import, Node built-ins only behind it)
 * for scripts/private-notes-check.ts. The PDS is the account's, so a stranger
 * can choose it: the probe goes through the SSRF guard (guardedFetch).
 */
import { guardedFetch } from "../net/safeFetch.ts";

export type SpacesSupport = "supported" | "unsupported" | "unknown";

export function classifySpacesProbe(status: number, body: unknown): SpacesSupport {
  const b = (body ?? {}) as { error?: unknown; message?: unknown };
  const error = typeof b.error === "string" ? b.error : "";
  const message = typeof b.message === "string" ? b.message : "";
  if (
    status === 400 &&
    error === "InvalidRequest" &&
    /invalid com\.atproto\.space\.getspace params|space-ref/i.test(message)
  ) {
    return "supported";
  }
  if (status === 404 || status === 501) return "unsupported";
  if (error === "MethodNotImplemented") return "unsupported";
  if (status === 400 && /no service configured for/i.test(message)) {
    return "unsupported";
  }
  return "unknown";
}

type FetchLike = (
  url: string,
  init?: { signal?: AbortSignal; cache?: "no-store"; headers?: Record<string, string> },
) => Promise<{ status: number; json(): Promise<unknown> }>;

export async function probeSpacesSupport(
  pdsUrl: string,
  fetchImpl: FetchLike = guardedFetch as unknown as FetchLike,
  timeoutMs = 5000,
): Promise<SpacesSupport> {
  try {
    const url = new URL("/xrpc/com.atproto.space.getSpace", pdsUrl);
    url.searchParams.set("space", "x");
    const res = await fetchImpl(url.toString(), {
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    const body = await res.json().catch(() => null);
    return classifySpacesProbe(res.status, body);
  } catch {
    return "unknown";
  }
}

// Per PDS origin, per process: a definitive answer for a day, "unknown" for
// a few minutes (so a blip doesn't stick).
const DEFINITIVE_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_MS = 5 * 60 * 1000;
const g = globalThis as unknown as {
  __tvlogSpacesSupport?: Map<string, { value: SpacesSupport; at: number }>;
};
const cache = (g.__tvlogSpacesSupport ??= new Map());

export async function spacesSupportFor(
  pdsUrl: string,
  fetchImpl?: FetchLike,
): Promise<SpacesSupport> {
  let origin: string;
  try {
    origin = new URL(pdsUrl).origin;
  } catch {
    return "unknown";
  }
  const hit = cache.get(origin);
  const now = Date.now();
  if (hit && now - hit.at < (hit.value === "unknown" ? UNKNOWN_MS : DEFINITIVE_MS)) {
    return hit.value;
  }
  const value = await probeSpacesSupport(origin, fetchImpl);
  cache.set(origin, { value, at: now });
  return value;
}
