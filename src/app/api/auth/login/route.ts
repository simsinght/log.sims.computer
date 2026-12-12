import { NextRequest, NextResponse } from "next/server";
import {
  authorizeWithFallback,
  oauthResolverFor,
  type OAuthClientTag,
} from "@/lib/atproto/oauth";
import { isSpacesHost } from "@/lib/atproto/spaces-hosts";
import {
  modeFromRecord,
  needsSpacesClient,
  readSettingsRecord,
} from "@/lib/atproto/diaryMode";
import { requestOrigin } from "@/lib/requestOrigin";
import { NEXT_COOKIE, UPGRADE_COOKIE, loginErrorPath, safeNextPath } from "@/lib/authGate";
import { tiers } from "@/lib/tiers/server";
import { isProduction } from "@/lib/config";

export const runtime = "nodejs";

// The client follows the account's diary mode (@/lib/atproto/diaryMode): its
// public at.stim.tv.settings/self record, read here without auth. A diary in
// a space or private notes need space grants, so the spaces client; anything
// else — bsky.social included — gets the default client, whose scope covers
// only the public-repo writes (./scopes). With no settings record (or one
// that can't be read right now) the host list in @/lib/atproto/spaces-hosts
// decides, as before: a listed host keeps its diary in a space. A failed read
// on an unlisted host picks the default client; the callback reads the mode
// again, and a private-notes account whose token then lacks the space grants
// gets its note writes refused (routing fails closed), never made public.
//
// This is an allowlist on purpose. An unauthenticated capability probe used to
// live here (401/403 = method exists, 404/501 = unknown method), but mainline
// PDS now auth-gates every com.atproto.* method before routing, so an unknown
// method also answers 401 and the probe classified every bsky.social account as
// spaces-capable. Capability is only knowable with a token, which the callback's
// detectSpacesCapability handles.

// The PDS endpoint in a DID document, or null.
function pdsFromDidDoc(doc: {
  service?: { id: string; serviceEndpoint: unknown }[];
}): string | null {
  const svc = doc.service?.find(
    (s) => s.id.endsWith("#atproto_pds") && typeof s.serviceEndpoint === "string"
  );
  return (svc?.serviceEndpoint as string | undefined) ?? null;
}

type Resolver = Awaited<ReturnType<typeof oauthResolverFor>>;

// Resolve the target account's identity (through the OAuth clients' shared
// caches, so authorize() below finds it cached). Returns the DID and PDS when
// the identifier resolved to an account (not for a PDS URL).
async function resolveTarget(
  resolver: Resolver,
  identifier: string
): Promise<{ did: string | null; handle: string | null; pdsUrl: string | null; pdsHost: string | null }> {
  if (/^https?:\/\//i.test(identifier)) {
    try {
      return { did: null, handle: null, pdsUrl: null, pdsHost: new URL(identifier).host };
    } catch {
      return { did: null, handle: null, pdsUrl: null, pdsHost: null };
    }
  }
  try {
    const id = await resolver.resolveIdentity(identifier);
    const pdsUrl = pdsFromDidDoc(id.didDoc);
    return {
      did: id.did,
      // Only a handle the user typed (and that resolved) is trusted here.
      handle: identifier.startsWith("did:") ? null : identifier,
      pdsUrl,
      pdsHost: pdsUrl ? new URL(pdsUrl).host : null,
    };
  } catch {
    return { did: null, handle: null, pdsUrl: null, pdsHost: null };
  }
}

// Choose the client from the account's settings record, else its host (see
// above).
async function chooseClientTag(
  did: string | null,
  pdsUrl: string | null,
  pdsHost: string | null
): Promise<OAuthClientTag> {
  const hostListed = !!pdsHost && isSpacesHost(pdsHost);
  let spaces = hostListed;
  if (did && pdsUrl) {
    const read = await readSettingsRecord(pdsUrl, did);
    if (read.kind === "record") {
      spaces = needsSpacesClient(modeFromRecord(read.value, hostListed));
    } else if (read.kind === "error") {
      console.error("[login] settings read failed; choosing by host", {
        detail: read.detail,
      });
    }
  }
  return spaces ? "spaces" : "default";
}

// The early guest-ceiling check, before the consent screen: a new guest past
// the ceiling is turned away here rather than after authorizing. The callback
// decides again, authoritatively (a PDS URL sign-in only gets that check).
async function refusedAsNewGuest(
  did: string,
  handle: string | null
): Promise<boolean> {
  try {
    const t = tiers();
    if (t.admission(did, handle) !== "refused") return false;
    // The owner may just have followed them: one (rate-limited) refresh first.
    await t.refreshForSignIn(did, handle);
    return t.admission(did, handle) === "refused";
  } catch {
    // Never break sign-in over this; the callback checks again.
    return false;
  }
}

// Back to the sign-in screen ("/") with the error, keeping the return path.
function loginError(code: string, origin: string, next?: string | null): NextResponse {
  return NextResponse.redirect(new URL(loginErrorPath(code, next), origin), {
    status: 302,
  });
}

// Classify the identifier without logging the raw value (a handle/DID/PDS URL
// can be privacy-relevant). For a URL we keep only the host.
function identifierShape(identifier: string): { shape: string; host?: string } {
  if (identifier.startsWith("did:")) return { shape: "did" };
  if (/^https?:\/\//i.test(identifier)) {
    try {
      return { shape: "url", host: new URL(identifier).host };
    } catch {
      return { shape: "url" };
    }
  }
  return { shape: "handle" };
}

// Accepts a handle (you.bsky.social / sim.pds.sims.computer), a DID
// (did:plc:… / did:web:…), or a PDS/entryway URL (https://pds.sims.computer).
// The oauth client's authorize() resolves all three shapes itself.
async function startLogin(identifier: string | null, next: string | null) {
  // The host this sign-in started on: its own OAuth client (client_id and
  // redirect URI on this origin), so the callback lands back here.
  const origin = await requestOrigin();
  if (!identifier || !identifier.trim()) {
    return loginError("missing", origin, next);
  }

  const value = identifier.trim();
  try {
    // Latency: identity first (one cached resolution, shared with authorize),
    // then the settings read, the guest check and the OAuth server metadata
    // all at once, so authorize() is left with little more than the PAR.
    const resolver = await oauthResolverFor(origin);
    const { did, handle, pdsUrl, pdsHost } = await resolveTarget(resolver, value);
    const warmMetadata = resolver.resolve(value).catch(() => null);
    const [tag, refused] = await Promise.all([
      chooseClientTag(did, pdsUrl, pdsHost),
      did ? refusedAsNewGuest(did, handle) : Promise.resolve(false),
      warmMetadata,
    ]);
    if (refused) {
      console.info("[login] new guest refused: guest ceiling reached");
      return loginError("closed", origin, next);
    }
    // No wire-state tagging: the SDK sends its own nonce as `state`, so the
    // client (origin + tag) is recorded by this client's wrapped state store
    // (nonce -> client) and recovered in the callback. See ./oauth-store.
    const url = await authorizeWithFallback(tag, value, origin);
    const res = NextResponse.redirect(url, { status: 302 });
    // Return path for the callback, parked in a short-lived cookie rather than
    // the OAuth state. Validated here and again in the callback; cleared when
    // absent so a stale one can't redirect a later sign-in.
    const safeNext = safeNextPath(next);
    if (safeNext) {
      res.cookies.set(NEXT_COOKIE, safeNext, {
        httpOnly: true,
        sameSite: "lax",
        secure: isProduction(),
        path: "/api/auth/",
        maxAge: 600,
      });
    } else {
      res.cookies.delete({ name: NEXT_COOKIE, path: "/api/auth/" });
    }
    // A sign-in, not the end of a private-notes upgrade someone abandoned.
    res.cookies.delete({ name: UPGRADE_COOKIE, path: "/api/auth/" });
    return res;
  } catch (err) {
    const e = err as { status?: number; error?: string; message?: string };
    console.error("[login] authorize failed", {
      ...identifierShape(value),
      status: e?.status,
      error: e?.error,
      message: e?.message,
    });
    return loginError("resolve", origin, next);
  }
}

export async function GET(request: NextRequest) {
  const params = new URL(request.url).searchParams;
  return startLogin(params.get("handle"), params.get("next"));
}

export async function POST(request: NextRequest) {
  let identifier: string | null = null;
  let next: string | null = null;
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    const body = await request.json().catch(() => ({}));
    identifier = typeof body.handle === "string" ? body.handle : null;
    next = typeof body.next === "string" ? body.next : null;
  } else {
    const form = await request.formData();
    const value = form.get("handle");
    identifier = typeof value === "string" ? value : null;
    const nextValue = form.get("next");
    next = typeof nextValue === "string" ? nextValue : null;
  }
  return startLogin(identifier, next);
}
