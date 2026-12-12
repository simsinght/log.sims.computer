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
 * - `blurb`: the provider's own words about itself, trimmed only for length
 *   (never reworded); `blurbSource` is where they say it, to refresh from
 *   (the full sentence is in the comment above each).
 * - `icon`: the provider's own mark, a file in public/signup-providers/
 *   (never hot-linked), unaltered apart from size; `tile: "light"` puts a dark
 *   mark on a light tile so it reads on the dark sheet. `iconSource` is where
 *   the file came from. A provider with no usable mark (none published, or
 *   its terms need permission tvlog doesn't have) gets a neutral monogram.
 * - `signUpUrl`: the provider's own sign-up page, linked if the in-app flow
 *   can't start (provider down, request refused).
 *
 * Standalone-loadable (no imports) for the check script and client code.
 */
export type SignupProviderIcon =
  | { kind: "image"; src: string; tile: "light" | "none"; iconSource: string }
  | { kind: "monogram"; letter: string };

export interface SignupProvider {
  id: string;
  name: string;
  host: string;
  blurb: string;
  blurbSource: string;
  icon: SignupProviderIcon;
  signUpUrl: string;
}

export const SIGNUP_PROVIDERS: readonly SignupProvider[] = [
  {
    id: "bluesky",
    name: "Bluesky",
    host: "bsky.social",
    // The site's meta description: "Social media as it should be. Find your
    // community among millions of users, unleash your creativity, and have
    // some fun again."
    blurb: "Social media as it should be. Find your community among millions of users.",
    blurbSource: "https://bsky.social",
    // Bluesky's trademark policy (https://bsky.social/about/support/trademarks,
    // §5.3) needs written permission to use the butterfly in a project or
    // tool; its official files are at https://bsky.social/about/support/icons.
    icon: { kind: "monogram", letter: "B" },
    signUpUrl: "https://bsky.app",
  },
  {
    id: "blacksky",
    name: "Blacksky",
    host: "blacksky.app",
    // The app's meta description: "Decentralized social media built for
    // community power, culture, and collective freedom." (first word dropped
    // to fit two lines at 360pt).
    blurb: "Social media built for community power, culture, and collective freedom.",
    blurbSource: "https://blacksky.community",
    icon: {
      kind: "image",
      src: "/signup-providers/blacksky.svg",
      tile: "light",
      iconSource: "https://blacksky.community/static/safari-pinned-tab.svg",
    },
    signUpUrl: "https://blacksky.community",
  },
  {
    id: "eurosky",
    name: "Eurosky",
    host: "eurosky.social",
    // The official account's bio: "Building open social web infrastructure
    // and apps in Europe. Public interest non-profit, part of Modal
    // Foundation."
    blurb: "Building open social web infrastructure and apps in Europe.",
    blurbSource: "https://bsky.app/profile/eurosky.social",
    icon: {
      kind: "image",
      src: "/signup-providers/eurosky.png",
      tile: "none",
      iconSource: "https://eurosky.tech/apple-touch-icon.png",
    },
    signUpUrl: "https://eurosky.tech",
  },
  {
    id: "selfhosted",
    name: "selfhosted.social",
    host: "selfhosted.social",
    // The official account's bio: "An independent ATProto PDS open to the
    // public, no invite code required. Follow for official communications
    // and updates."
    blurb: "An independent ATProto PDS open to the public, no invite code required.",
    blurbSource: "https://bsky.app/profile/selfhosted.social",
    // No mark published: the site's favicon and the account's avatar are a
    // photo, not a logo.
    icon: { kind: "monogram", letter: "S" },
    signUpUrl: "https://selfhosted.social",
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
