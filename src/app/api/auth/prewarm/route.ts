import { NextRequest } from "next/server";
import { oauthResolverFor } from "@/lib/atproto/oauth";
import { requestOrigin } from "@/lib/requestOrigin";

export const runtime = "nodejs";

// Sign-in prewarm. The login page calls this for the account suggestion a user
// is about to pick, so that /api/auth/login, a moment later, finds the
// account's identity (DID document, handle) and its PDS / authorization-server
// metadata already in the OAuth clients' shared caches and goes almost
// straight to the PAR request.
//
// Deliberately narrow: a did:plc only (no handles, URLs or did:web), nothing
// returned (always 204, so it is no resolver oracle), no authorization request,
// state, cookie or session, and a process-wide cap per minute. It fetches only
// what /api/auth/login would fetch for the same input anyway, and repeats are
// served from the cache.

const DID_PLC = /^did:plc:[a-z2-7]{24}$/;
const PER_MINUTE = 60;

const budget = { start: 0, count: 0 };

function underCap(now: number): boolean {
  if (now - budget.start >= 60_000) {
    budget.start = now;
    budget.count = 0;
  }
  budget.count += 1;
  return budget.count <= PER_MINUTE;
}

export async function GET(request: NextRequest) {
  const did = request.nextUrl.searchParams.get("did") ?? "";
  if (DID_PLC.test(did) && underCap(Date.now())) {
    try {
      const resolver = await oauthResolverFor(await requestOrigin());
      await resolver.resolve(did, { signal: AbortSignal.timeout(5000) });
    } catch {
      // A failed prewarm just means the sign-in does the lookups itself.
    }
  }
  return new Response(null, {
    status: 204,
    headers: { "Cache-Control": "no-store" },
  });
}
