import {
  NodeOAuthClient,
  type AuthorizationServerMetadataCache,
  type DidCache,
  type HandleCache,
  type ProtectedResourceMetadataCache,
} from "@atproto/oauth-client-node";
import { JoseKey } from "@atproto/jwk-jose";
import { APP_ORIGINS, PRIMARY_ORIGIN } from "@/config/hosts";
import { guardedFetch } from "@/lib/net/safeFetch";
import path from "node:path";
import {
  dataDir,
  openKeyValueMap,
  readJsonFile,
  writeFileAtomic,
} from "@/lib/durableStore";
import {
  resolveClientFromState,
  resolveClientTagFromState,
  setSessionBackend,
  sharedSessionStore,
  storedSessionClient,
  taggedStateStore,
  type OAuthClientRef,
  type OAuthClientTag,
} from "@/lib/atproto/oauth-store";
import {
  OAUTH_SCOPE,
  SPACES_OAUTH_SCOPE,
  clientScopes,
} from "@/lib/atproto/scopes";
import { singleton } from "@/lib/singleton";
import { oauthErrorFields } from "@/lib/atproto/oauthErrorReason";
import {
  encodeSignInState,
  isGrantRefusal,
  type SpacesIntent,
} from "@/lib/atproto/grantFallback";

export type { OAuthClientTag, OAuthClientRef };
export { resolveClientTagFromState };

// Both clients' scopes are granular (repo grants, plus the permission set's
// space grants for the spaces client); see ./scopes for what each grant is
// for and why existing sessions are unaffected by a change.
export { OAUTH_SCOPE, SPACES_OAUTH_SCOPE };

const HANDLE_RESOLVER = "https://bsky.social";

// OAuthClientTag ("default" | "spaces") is defined in ./oauth-store and
// re-exported above. It records which client a session was created with, so
// getAuthedAgent restores with the same client_id the token was issued to.

// The metadata declares every scope a sign-in may ask for (with
// TVLOG_OAUTH_INCLUDE=on, both the include form and the explicit form:
// ./scopes clientScopes); authorizeWithFallback picks which to request.
function metadataFor(tag: OAuthClientTag): { path: string; scope: string } {
  return tag === "spaces"
    ? { path: "spaces-client-metadata.json", scope: clientScopes("spaces").metadata }
    : { path: "client-metadata.json", scope: clientScopes("default").metadata };
}

function buildMetadata(tag: OAuthClientTag, baseUrl: string) {
  const base = baseUrl.replace(/\/$/, "");
  const { path, scope } = metadataFor(tag);
  return {
    client_id: `${base}/api/auth/${path}`,
    // Name and logo: the reference consent screen (@atproto/oauth-provider-ui)
    // shows them only for clients the authorization server marks trusted;
    // for others it shows the client_id's URL. Declared anyway (harmless,
    // and used wherever a server does trust us). No tos_uri/policy_uri: tvlog
    // has no such pages, and without them the consent screen's "terms of
    // service and privacy policy" words render as plain, unlinked text.
    client_name: "tvlog",
    logo_uri: `${base}/icons/icon-192.png`,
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

// One OAuth client per (origin, tag): a web client's client_id is the URL of
// its metadata document and its redirect URI must be on that same origin, so
// every host in TVLOG_HOSTS publishes its own pair of documents (same scopes,
// same jwks/signing key, its own client_id/redirect_uri/client_uri). The
// authorization server treats each as a separate app: a user consents once
// per host.
export function clientMetadata(baseUrl: string = PRIMARY_ORIGIN) {
  return buildMetadata("default", baseUrl);
}

// Second client, for accounts that keep their diary or their notes in a space.
// Shares the jwks/callback with the default client; its scope adds the
// permission set's space grants. Other logins never see this metadata (see
// the login route).
export function spacesClientMetadata(baseUrl: string = PRIMARY_ORIGIN) {
  return buildMetadata("spaces", baseUrl);
}

// A small in-memory TTL map, the shape the OAuth client's caches take
// (@atproto-labs/simple-store's SimpleStore: get/set/del).
class TtlStore<K, V> {
  private map = new Map<K, { value: V; expires: number }>();
  constructor(
    private ttlMs: number,
    private max: number,
  ) {}
  get(key: K): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    return hit.value;
  }
  set(key: K, value: V): void {
    this.map.delete(key);
    if (this.map.size >= this.max) {
      // Oldest insertion first (Map keeps insertion order).
      const oldest = this.map.keys().next();
      if (!oldest.done) this.map.delete(oldest.value);
    }
    this.map.set(key, { value, expires: Date.now() + this.ttlMs });
  }
  del(key: K): void {
    this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

// Resolver caches shared by every client instance (each host x tag is its
// own NodeOAuthClient, and the login route resolves through the default one
// before authorizing with whichever it picks), so a sign-in's identity and
// server metadata are fetched once, not once per client. TTLs: the library's
// own for DIDs (1 h) and handles (10 min); metadata 5 min (library: 60 s).
interface ResolverCaches {
  didCache: DidCache;
  handleCache: HandleCache;
  protectedResourceMetadataCache: ProtectedResourceMetadataCache;
  authorizationServerMetadataCache: AuthorizationServerMetadataCache;
}

interface OAuthGlobals {
  keyPromise?: Promise<JoseKey>;
  caches?: ResolverCaches;
  // Keyed by `${origin} ${tag}`.
  clientPromises?: Record<string, Promise<NodeOAuthClient>>;
}

const store = singleton<OAuthGlobals>("__atprotoOAuth", () => ({}));

store.caches ??= {
  didCache: new TtlStore(60 * 60e3, 1000),
  handleCache: new TtlStore(10 * 60e3, 1000),
  protectedResourceMetadataCache: new TtlStore(5 * 60e3, 200),
  authorizationServerMetadataCache: new TtlStore(5 * 60e3, 200),
};
const caches = store.caches;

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

function installSessionBackend(): void {
  // Durable (file-backed) when TVLOG_DATA_DIR is set, else in memory. Installed
  // once; every client then shares it.
  setSessionBackend(() => openKeyValueMap("oauth-sessions"));
}

async function buildClient(
  tag: OAuthClientTag,
  origin: string,
): Promise<NodeOAuthClient> {
  const key = await getSigningKey();
  installSessionBackend();
  return new NodeOAuthClient({
    clientMetadata:
      tag === "spaces" ? spacesClientMetadata(origin) : clientMetadata(origin),
    keyset: [key],
    handleResolver: HANDLE_RESOLVER,
    // Every request the client makes goes to a host a stranger can choose
    // (their DID document, PDS, authorization server; and every request of
    // an OAuth session), so all of it goes through the SSRF guard: https to
    // public addresses only, no redirects, timeout, size cap.
    fetch: guardedFetch,
    ...caches,
    // Every client shares ONE underlying state map and ONE session map (via
    // the globalThis singletons in ./oauth-store). Both are wrapped per client:
    // the state store records this flow's nonce -> (origin, tag) so the
    // callback exchanges the code with the client that started it, and the
    // session store stamps the record with (origin, tag) so a later restore —
    // from any host — uses the client_id the tokens were issued to.
    stateStore: taggedStateStore(tag, origin),
    sessionStore: sharedSessionStore({ origin, tag }),
  });
}

/**
 * The OAuth client for `tag` published on `origin` (default: the primary
 * host). `origin` must be a configured origin, or one recorded with a stored
 * session or state — never a raw request header (see @/config/hosts).
 */
export function getOAuthClient(
  tag: OAuthClientTag = "default",
  origin: string = PRIMARY_ORIGIN,
): Promise<NodeOAuthClient> {
  if (!APP_ORIGINS.includes(origin)) {
    // A session issued on a host since dropped from TVLOG_HOSTS: still try
    // its own client (the only one its tokens can refresh with).
    console.warn("[oauth] client for an origin not in TVLOG_HOSTS", { tag });
  }
  store.clientPromises ??= {};
  const id = `${origin} ${tag}`;
  store.clientPromises[id] ??= buildClient(tag, origin);
  return store.clientPromises[id];
}

/**
 * Identity and OAuth-metadata resolution through the shared caches above, so
 * what the login route looks up before authorizing is what authorize() then
 * finds cached. No authorization request or state is created.
 */
export async function oauthResolverFor(origin: string = PRIMARY_ORIGIN) {
  return (await getOAuthClient("default", origin)).oauthResolver;
}

/**
 * The client that issued the stored OAuth session for `did` (recorded with
 * the session; a record from before multi-host is the primary host with the
 * cookie's tag). Independent of the host the current request arrived on:
 * server-side refresh must use the client the tokens were issued to.
 */
export async function getSessionOAuthClient(
  did: string,
  cookieTag: OAuthClientTag | undefined,
): Promise<{ client: NodeOAuthClient; ref: Required<OAuthClientRef> }> {
  installSessionBackend();
  const ref = storedSessionClient(did, PRIMARY_ORIGIN, cookieTag ?? "default");
  return { client: await getOAuthClient(ref.tag, ref.origin), ref };
}

/**
 * The client that started the flow a callback's `state` belongs to
 * (single-use). Unknown state: the host the callback arrived on, default tag.
 */
export function resolveCallbackClient(
  state: string | null | undefined,
  requestOrigin: string,
): Required<OAuthClientRef> {
  return resolveClientFromState(state, PRIMARY_ORIGIN, requestOrigin);
}

function isInvalidScope(err: unknown): boolean {
  return (err as { error?: unknown } | null)?.error === "invalid_scope";
}

/**
 * client.authorize(input) for the given client, asking for the client's
 * scope (./scopes clientScopes: the permission-set include when
 * TVLOG_OAUTH_INCLUDE=on, else the explicit repo: scopes), and retried with
 * the next scope in line when the authorization server refuses the request
 * with invalid_scope:
 *  - include refused (the set can't be resolved: DNS or lexicon publishing
 *    broken, or a server that doesn't take includes) -> the explicit scopes;
 *  - explicit refused (the server still holds the previous release's
 *    metadata in its cache, 10 minutes on the reference provider) -> the
 *    previous release's scope, which only that old metadata declares.
 * Only invalid_scope is retried; the last attempt's failure is what the
 * caller sees. `origin` is the host the sign-in started on (each host is its
 * own client).
 */
export async function authorizeWithFallback(
  tag: OAuthClientTag,
  input: string,
  origin: string = PRIMARY_ORIGIN,
  // `prompt: "create"` (OpenID Connect Prompt Create, which the reference
  // atproto authorization server implements): open the provider's sign-up
  // step instead of its sign-in ("Create an account", /api/auth/signup).
  // Sent in the pushed authorization request with everything else.
  extra: { prompt?: "create"; state?: string } = {},
): Promise<URL> {
  const client = await getOAuthClient(tag, origin);
  const { request, fallbacks } = clientScopes(tag);
  const attempts = [request, ...fallbacks];
  for (let i = 0; ; i++) {
    try {
      return await client.authorize(input, { ...extra, scope: attempts[i] });
    } catch (err) {
      if (!isInvalidScope(err) || i === attempts.length - 1) throw err;
      // Never the error_description: free text from the account's server.
      console.warn("[oauth] scope refused; retrying with the next scope", {
        tag,
        attempt: i + 1,
        ...oauthErrorFields(err),
      });
    }
  }
}

/**
 * Start a sign-in with the full grant (the spaces client: notes permissions
 * included), falling back to the basic grant (the default client) when the
 * account's authorization server refuses it at the authorization request
 * (./grantFallback). `intent` is the client the account's own setup calls
 * for, carried to the callback. Returns the authorize URL and which client
 * it is for.
 */
export async function authorizeSignIn(
  input: string,
  origin: string,
  opts: { intent: SpacesIntent; basicOnly?: boolean; prompt?: "create" },
): Promise<{ url: URL; tag: OAuthClientTag }> {
  const { intent, basicOnly, prompt } = opts;
  if (!basicOnly) {
    try {
      const url = await authorizeWithFallback("spaces", input, origin, {
        ...(prompt ? { prompt } : {}),
        state: encodeSignInState({ full: true, retry: input, intent }),
      });
      return { url, tag: "spaces" };
    } catch (err) {
      if (!isGrantRefusal(err)) throw err;
      console.warn("[oauth] full grant refused; signing in with the basic grant", oauthErrorFields(err));
    }
  }
  const url = await authorizeWithFallback("default", input, origin, {
    ...(prompt ? { prompt } : {}),
    state: encodeSignInState({ full: false, intent }),
  });
  return { url, tag: "default" };
}
