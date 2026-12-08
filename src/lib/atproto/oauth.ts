import { NodeOAuthClient } from "@atproto/oauth-client-node";
import { JoseKey } from "@atproto/jwk-jose";
import { BASE_URL } from "@/config/baseUrl";
import path from "node:path";
import {
  dataDir,
  openKeyValueMap,
  readJsonFile,
  writeFileAtomic,
} from "@/lib/durableStore";
import {
  resolveClientTagFromState,
  setSessionBackend,
  sharedSessionStore,
  taggedStateStore,
  type OAuthClientTag,
} from "@/lib/atproto/oauth-store";
import {
  OAUTH_SCOPE,
  PREVIOUS_OAUTH_SCOPE,
  PREVIOUS_SPACES_OAUTH_SCOPE,
  SPACES_OAUTH_SCOPE,
} from "@/lib/atproto/scopes";

export type { OAuthClientTag };
export { resolveClientTagFromState };

// Both clients' scopes are granular (repo + blob, plus the permission set's
// space grants for the spaces client); see ./scopes for what each grant is
// for and why existing sessions are unaffected by a change.
export { OAUTH_SCOPE, SPACES_OAUTH_SCOPE };

const HANDLE_RESOLVER = "https://bsky.social";

// OAuthClientTag ("default" | "spaces") is defined in ./oauth-store and
// re-exported above. It records which client a session was created with, so
// getAuthedAgent restores with the same client_id the token was issued to.

function metadataFor(tag: OAuthClientTag): { path: string; scope: string } {
  return tag === "spaces"
    ? { path: "spaces-client-metadata.json", scope: SPACES_OAUTH_SCOPE }
    : { path: "client-metadata.json", scope: OAUTH_SCOPE };
}

function buildMetadata(tag: OAuthClientTag, baseUrl: string) {
  const base = baseUrl.replace(/\/$/, "");
  const { path, scope } = metadataFor(tag);
  return {
    client_id: `${base}/api/auth/${path}`,
    client_name: "tvlog",
    client_uri: base,
    redirect_uris: [`${base}/api/auth/callback`] as [string, ...string[]],
    scope,
    grant_types: ["authorization_code", "refresh_token"] as [
      "authorization_code",
      "refresh_token",
    ],
    response_types: ["code"] as ["code"],
    application_type: "web" as const,
    token_endpoint_auth_method: "private_key_jwt" as const,
    token_endpoint_auth_signing_alg: "ES256",
    dpop_bound_access_tokens: true,
    jwks_uri: `${base}/api/auth/jwks.json`,
  };
}

export function clientMetadata(baseUrl: string = BASE_URL) {
  return buildMetadata("default", baseUrl);
}

// Second client, for accounts that keep their diary or their notes in a space.
// Shares the jwks/callback with the default client; its scope adds the
// permission set's space grants. Other logins never see this metadata (see
// the login route).
export function spacesClientMetadata(baseUrl: string = BASE_URL) {
  return buildMetadata("spaces", baseUrl);
}

interface OAuthGlobals {
  keyPromise?: Promise<JoseKey>;
  clientPromises?: Partial<Record<OAuthClientTag, Promise<NodeOAuthClient>>>;
}

const globals = globalThis as typeof globalThis & {
  __atprotoOAuth?: OAuthGlobals;
};
globals.__atprotoOAuth ??= {};
const store = globals.__atprotoOAuth;

const SIGNING_KID = "log-sims-oauth";
const SIGNING_KEY_FILE = "oauth-signing-key.json";

// The confidential client's private_key_jwt key. The authorization server ties
// every refresh token to the key that obtained it, so a key regenerated on
// boot (the old behaviour) breaks every session's next refresh even if the
// session store survived. With TVLOG_DATA_DIR set the key is generated once
// and kept in the data dir; without it, a fresh key per process as before.
async function loadOrCreateSigningKey(): Promise<JoseKey> {
  const dir = dataDir();
  if (!dir) return JoseKey.generate(["ES256"], SIGNING_KID);

  const file = path.join(dir, SIGNING_KEY_FILE);
  const saved = readJsonFile<Record<string, unknown>>(file);
  if (saved) {
    try {
      return await JoseKey.fromJWK(saved, SIGNING_KID);
    } catch {
      console.error("[oauth] stored signing key unusable; generating a new one");
    }
  }
  const key = await JoseKey.generate(["ES256"], SIGNING_KID);
  try {
    writeFileAtomic(file, JSON.stringify(key.privateJwk));
  } catch (err) {
    console.error("[oauth] could not persist signing key; it will change on restart", {
      code: (err as { code?: string })?.code,
    });
  }
  return key;
}

function getSigningKey(): Promise<JoseKey> {
  store.keyPromise ??= loadOrCreateSigningKey();
  return store.keyPromise;
}

export async function getPublicJwks() {
  const key = await getSigningKey();
  return { keys: [key.publicJwk] };
}

async function buildClient(tag: OAuthClientTag): Promise<NodeOAuthClient> {
  const key = await getSigningKey();
  // Durable (file-backed) when TVLOG_DATA_DIR is set, else in memory. Installed
  // once; both clients then share it.
  setSessionBackend(() => openKeyValueMap("oauth-sessions"));
  return new NodeOAuthClient({
    clientMetadata: tag === "spaces" ? spacesClientMetadata() : clientMetadata(),
    keyset: [key],
    handleResolver: HANDLE_RESOLVER,
    // Both clients share ONE underlying state map and ONE session map (via the
    // globalThis singletons in ./oauth-store). The state store is wrapped per
    // client so it records this flow's nonce -> tag, letting the callback restore
    // with the same client_id the token was issued to.
    stateStore: taggedStateStore(tag),
    sessionStore: sharedSessionStore(),
  });
}

export function getOAuthClient(
  tag: OAuthClientTag = "default",
): Promise<NodeOAuthClient> {
  store.clientPromises ??= {};
  store.clientPromises[tag] ??= buildClient(tag);
  return store.clientPromises[tag];
}

export function getSpacesOAuthClient(): Promise<NodeOAuthClient> {
  return getOAuthClient("spaces");
}

function isInvalidScope(err: unknown): boolean {
  return (err as { error?: unknown } | null)?.error === "invalid_scope";
}

/**
 * client.authorize(input) for the given client, retried once with the scope
 * that client asked for before the narrow scopes when the authorization
 * server refuses the request with invalid_scope. An authorization server
 * caches client metadata (the reference provider for 10 minutes, per
 * process), so for a while after a deploy it can still hold the previous
 * metadata and reject the new tokens as undeclared; the previous scope is
 * exactly what that metadata declared. Only invalid_scope is retried, and
 * the retry's own failure is what the caller sees.
 */
export async function authorizeWithFallback(
  tag: OAuthClientTag,
  input: string,
): Promise<URL> {
  const client = await getOAuthClient(tag);
  try {
    return await client.authorize(input);
  } catch (err) {
    if (!isInvalidScope(err)) throw err;
    console.warn("[oauth] scope refused; retrying with the previous scope", {
      tag,
      description: (err as { errorDescription?: unknown }).errorDescription,
    });
    const scope = tag === "spaces" ? PREVIOUS_SPACES_OAUTH_SCOPE : PREVIOUS_OAUTH_SCOPE;
    return client.authorize(input, { scope });
  }
}
