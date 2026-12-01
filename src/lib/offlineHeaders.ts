// Shared by the middleware and the root layout: how the service worker learns
// whose page a response is and which build produced it (docs/architecture.md
// "Offline"). No next/headers or Node-only imports.

/** Response header: an opaque per-account key on signed-in page responses. */
export const ACCOUNT_HEADER = "x-tvlog-acct";
/** Response header: the build id of the server that rendered the response. */
export const BUILD_HEADER = "x-tvlog-build";

export const BUILD_ID = process.env.TVLOG_BUILD_ID ?? "dev";

const memo = new Map<string, string>();

/**
 * A short, stable, non-reversible key for an account (first 16 hex chars of
 * SHA-256 of the DID). The service worker names its saved-page caches with it
 * so one account's saved pages are never served to another.
 */
export async function accountKey(did: string): Promise<string> {
  const hit = memo.get(did);
  if (hit) return hit;
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`tvlog-offline:${did}`),
  );
  const key = Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  if (memo.size > 100) memo.clear();
  memo.set(did, key);
  return key;
}
