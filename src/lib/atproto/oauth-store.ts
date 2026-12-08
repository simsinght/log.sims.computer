/**
 * OAuth state/session stores shared by every NodeOAuthClient instance — one
 * per (origin, tag): each host in TVLOG_HOSTS has a default and a spaces
 * client — plus the nonce→client mapping the callback needs to exchange the
 * code with the client that started the flow, and the client stamp on each
 * stored session that a restore needs (see storedSessionClient).
 *
 * Why a nonce→tag map rather than a tagged `state` string: the OAuth SDK does
 * NOT use our `options.state` as the wire value. `authorize()` generates its own
 * nonce, uses it both as the wire `state` param and as the state-store key, and
 * buries our `options.state` as `appState` inside the stored value
 * (@atproto/oauth-client authorize(), ~line 84). So the callback only ever sees
 * the SDK nonce. We capture the tag at the one moment it's knowable — when the
 * SDK writes the state entry — by wrapping each client's `set` to also record
 * `nonce → tag`. All wrappers write to ONE underlying state map so either client
 * can read/refresh any entry; the tag map just remembers who initiated it.
 *
 * Kept free of `@/` path aliases and runtime imports (types only) so it can be
 * exercised directly by a plain node script.
 */
import type {
  NodeSavedSession,
  NodeSavedSessionStore,
  NodeSavedState,
  NodeSavedStateStore,
} from "@atproto/oauth-client-node";

export type OAuthClientTag = "default" | "spaces";

/**
 * Which OAuth client issued something: the public origin it is published on
 * (one of TVLOG_HOSTS; each origin is its own client_id) and its tag. A
 * missing origin means the primary host — everything stored before there was
 * more than one host.
 */
export interface OAuthClientRef {
  origin?: string;
  tag: OAuthClientTag;
}

// The field this app adds to a stored session record to remember its issuing
// client. The SDK ignores unknown fields (node-dpop-store spreads them
// through), and rewrites the record through the same client on refresh.
export const SESSION_CLIENT_FIELD = "tvlogClient";

// The slice of Map the session store needs, so a durable (file-backed) map
// from @/lib/durableStore can stand in for a plain Map.
export interface SessionBackend {
  get(key: string): NodeSavedSession | undefined;
  set(key: string, value: NodeSavedSession): unknown;
  delete(key: string): unknown;
}

interface OAuthStoreGlobals {
  // In memory on purpose: an entry only spans one login round trip.
  stateStore?: Map<string, NodeSavedState>;
  // Keyed by DID. In memory unless setSessionBackend() installed a durable map
  // (see ../atproto/oauth.ts) — that is what lets a sign-in outlive a restart.
  sessionStore?: SessionBackend;
  // A plain tag (older entries) means the primary host.
  nonceTags?: Map<string, OAuthClientTag | OAuthClientRef>;
}

const globalRef = globalThis as typeof globalThis & {
  __atprotoOAuthStore?: OAuthStoreGlobals;
};
globalRef.__atprotoOAuthStore ??= {};
const stores = globalRef.__atprotoOAuthStore;

function stateMap(): Map<string, NodeSavedState> {
  return (stores.stateStore ??= new Map());
}
function sessionMap(): SessionBackend {
  return (stores.sessionStore ??= new Map());
}

/**
 * Install the session store's backing map (once per process; later calls are
 * ignored so every client keeps sharing the same one). Must run before the
 * first session read or write.
 */
export function setSessionBackend(create: () => SessionBackend): void {
  stores.sessionStore ??= create();
}
function nonceTagMap(): Map<string, OAuthClientTag | OAuthClientRef> {
  return (stores.nonceTags ??= new Map());
}

/**
 * The shared state store, wrapped for one client so `set` also records the
 * nonce's originating client tag. Every tagged wrapper reads/writes the same
 * underlying map — only the tag side-record differs per client.
 */
export function taggedStateStore(
  tag: OAuthClientTag,
  origin?: string,
): NodeSavedStateStore {
  return {
    get: (key) => stateMap().get(key),
    set: (key, value) => {
      stateMap().set(key, value);
      nonceTagMap().set(key, origin ? { origin, tag } : tag);
    },
    del: (key) => {
      stateMap().delete(key);
      nonceTagMap().delete(key);
    },
  };
}

/** How many OAuth sessions are stored (a count, for the resource metrics). */
export function oauthSessionCount(): number {
  const size = (stores.sessionStore as { size?: unknown } | undefined)?.size;
  return typeof size === "number" ? size : 0;
}

/**
 * The shared session store (ONE record per DID). Given the client it is
 * wrapped for, `set` also stamps the record with that client
 * (SESSION_CLIENT_FIELD), so a later restore — on whichever host the request
 * arrives — uses the client_id the tokens were issued to. A refresh writes
 * back through the client that restored it, which is that same client.
 */
export function sharedSessionStore(client?: OAuthClientRef): NodeSavedSessionStore {
  return {
    get: (key) => sessionMap().get(key),
    set: (key, value) => {
      sessionMap().set(
        key,
        client
          ? ({
              ...value,
              [SESSION_CLIENT_FIELD]: { origin: client.origin, tag: client.tag },
            } as NodeSavedSession)
          : value,
      );
    },
    del: (key) => {
      sessionMap().delete(key);
    },
  };
}

function isTag(value: unknown): value is OAuthClientTag {
  return value === "default" || value === "spaces";
}

/**
 * The client that issued the stored session for `did`, from its record. A
 * record without the stamp (written before multi-host) was issued on the
 * primary host by the client the cookie remembers (`fallbackTag`); no record
 * at all answers the same, and the restore then fails as before.
 */
export function storedSessionClient(
  did: string,
  primaryOrigin: string,
  fallbackTag: OAuthClientTag = "default",
): Required<OAuthClientRef> {
  const record = sessionMap().get(did) as
    | (NodeSavedSession & { [SESSION_CLIENT_FIELD]?: unknown })
    | undefined;
  const stamp = record?.[SESSION_CLIENT_FIELD] as
    | { origin?: unknown; tag?: unknown }
    | undefined;
  return {
    origin:
      typeof stamp?.origin === "string" && stamp.origin ? stamp.origin : primaryOrigin,
    tag: isTag(stamp?.tag) ? stamp.tag : fallbackTag,
  };
}

/**
 * Resolve — and consume, single-use — the client tag for a callback's `state`
 * nonce. Defaults to "default" for absent/unknown state (a legacy session, or a
 * nonce whose tag was already consumed), so the legacy client handles anything
 * we can't attribute.
 */
export function resolveClientTagFromState(
  state: string | null | undefined,
): OAuthClientTag {
  return resolveClientFromState(state, "").tag;
}

/**
 * Resolve — and consume, single-use — the client (origin + tag) that started
 * the flow for a callback's `state` nonce. A record without an origin (older
 * entries) is the primary host; an absent/unknown state is `fallbackOrigin`
 * (the host the callback arrived on) with the default client.
 */
export function resolveClientFromState(
  state: string | null | undefined,
  primaryOrigin: string,
  fallbackOrigin: string = primaryOrigin,
): Required<OAuthClientRef> {
  const entry = state ? nonceTagMap().get(state) : undefined;
  if (state && entry) nonceTagMap().delete(state);
  if (!entry) return { origin: fallbackOrigin, tag: "default" };
  if (typeof entry === "string") return { origin: primaryOrigin, tag: entry };
  return { origin: entry.origin || primaryOrigin, tag: entry.tag };
}
