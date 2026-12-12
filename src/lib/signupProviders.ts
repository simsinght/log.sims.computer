/**
 * "Create an account": the account providers offered on /login. tvlog hosts
 * no accounts; a new account lives with the provider the person picks and
 * works in every atproto app. Edit this list to change what is offered.
 *
 * Every entry was checked to support account creation inside the OAuth flow:
 * its authorization server metadata (/.well-known/oauth-authorization-server)
 * lists "create" in prompt_values_supported, and a pushed authorization
 * request with prompt=create and tvlog's scopes was accepted. Before adding a
 * host, check the same (scripts/signup-providers-check.ts checks the shape;
 * the network checks are by hand, see docs/architecture.md "Create an
 * account").
 *
 * - `host`: the PDS or entryway the authorization request goes to (as a
 *   https URL). Nothing else here is trusted for that: the OAuth client
 *   resolves the server's metadata through the SSRF guard and checks the
 *   issuer exactly as for a sign-in.
 * - `note`: at most one short neutral line, shown under the host.
 * - `signUpUrl`: the provider's own sign-up page, linked if the in-app flow
 *   can't start (provider down, request refused).
 *
 * Standalone-loadable (no imports) for the check script and client code.
 */
export interface SignupProvider {
  id: string;
  name: string;
  host: string;
  note?: string;
  signUpUrl: string;
}

export const SIGNUP_PROVIDERS: readonly SignupProvider[] = [
  {
    id: "bluesky",
    name: "Bluesky",
    host: "bsky.social",
    signUpUrl: "https://bsky.app",
  },
  {
    id: "blacksky",
    name: "Blacksky",
    host: "blacksky.app",
    signUpUrl: "https://blacksky.community",
  },
  {
    id: "eurosky",
    name: "Eurosky",
    host: "eurosky.social",
    note: "Hosted in Europe",
    signUpUrl: "https://eurosky.tech",
  },
  {
    id: "selfhosted",
    name: "selfhosted.social",
    host: "selfhosted.social",
    note: "Community-run",
    signUpUrl: "https://selfhosted.social",
  },
  {
    id: "northsky",
    name: "Northsky",
    host: "northsky.social",
    note: "Invite code needed",
    signUpUrl: "https://northskysocial.ca",
  },
];

/** The provider preselected in the chooser. */
export const DEFAULT_SIGNUP_PROVIDER = SIGNUP_PROVIDERS[0];

export function signupProviderById(id: string | null | undefined): SignupProvider | null {
  if (!id) return null;
  return SIGNUP_PROVIDERS.find((p) => p.id === id) ?? null;
}

/** What the OAuth client's authorize() is given: the server's https URL. */
export function signupServiceUrl(p: SignupProvider): string {
  return `https://${p.host}`;
}

/** The sign-up start route for a provider (Continue in the chooser). */
export function signupStartPath(p: SignupProvider, next?: string | null): string {
  const q = new URLSearchParams({ provider: p.id });
  if (next) q.set("next", next);
  return `/api/auth/signup?${q}`;
}
