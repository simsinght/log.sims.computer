import { NextRequest, NextResponse } from "next/server";
import {
  authorizeSignIn,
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
import { oauthErrorFields } from "@/lib/atproto/oauthErrorReason";
import { signInIdentifier } from "@/lib/signInIdentifier";

export const runtime = "nodejs";

// Every sign-in asks for the full grant (the spaces client: notes
// permissions included) and falls back to the basic grant (the default
// client) where the account's server won't take it (@/lib/atproto/oauth
// authorizeSignIn, @/lib/atproto/grantFallback). What used to pick the client
// still runs, as the account's *intent*: its public at.stim.tv.settings/self
// record (@/lib/atproto/diaryMode) read without auth, else the host list in
// @/lib/atproto/spaces-hosts (a listed host keeps its diary in a space). The
// callback stores it as session.spacesIntent, which decides how notes route
// while the settings record can't be read (privateNotes.ts repoNotesRoute).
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

// Classify the identifier without logging the raw value (a handle, DID or
// PDS URL, its host included, can be privacy-relevant).
function identifierShape(identifier: string): "did" | "url" | "handle" {
  if (identifier.startsWith("did:")) return "did";
  if (/^https?:\/\//i.test(identifier)) return "url";
  return "handle";
}

// Accepts a handle (you.bsky.social / sim.pds.sims.computer, with or
// without a leading "@"), a DID
// (did:plc:… / did:web:…), or a PDS/entryway URL (https://pds.sims.computer).
// The oauth client's authorize() resolves all three shapes itself.
async function startLogin(identifier: string | null, next: string | null, basicOnly = false) {
  // The host this sign-in started on: its own OAuth client (client_id and
  // redirect URI on this origin), so the callback lands back here.
  const origin = await requestOrigin();
  // Trimmed, one leading "@" dropped (@/lib/signInIdentifier).
  const value = signInIdentifier(identifier);
  if (!value) {
    return loginError("missing", origin, next);
  }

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
    // Every sign-in asks for the full grant (notes permissions included) up
    // front, and falls back to the basic grant where the account's server
    // won't take it (@/lib/atproto/grantFallback). `tag` — what the account's
    // own setup calls for (a diary or notes in a space, or a spaces host) —
    // goes along as the intent, for routing when the settings record can't be
    // read. `basic=1`: the callback is retrying after a refused full grant.
    const { url } = await authorizeSignIn(value, origin, { intent: tag, basicOnly });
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
    // A reason and status only: the error's message names the handle, the
    // PDS or the issuer (src/lib/atproto/oauthErrorReason.ts).
    console.error("[login] authorize failed", {
      shape: identifierShape(value),
      ...oauthErrorFields(err),
    });
    return loginError("resolve", origin, next);
  }
}

export async function GET(request: NextRequest) {
  const params = new URL(request.url).searchParams;
  return startLogin(params.get("handle"), params.get("next"), params.get("basic") === "1");
}

export async function POST(request: NextRequest) {
  let identifier: string | null = null;
  let next: string | null = null;
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    // A body that isn't a JSON object (malformed, null, a string, an array)
    // carries no handle: the same "missing" answer as an empty one.
    const parsed: unknown = await request.json().catch(() => null);
    const body = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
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
