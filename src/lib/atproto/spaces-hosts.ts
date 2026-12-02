import type { AppSession } from "@/lib/session";

// PDS hosts tvlog uses permissioned spaces on. Shared by the login route
// (which picks the spaces OAuth client for these hosts), sign-in (which only
// probes/ensures spaces for these hosts) and the routing layer (which fails
// closed for these hosts: their diary must never fall back to the public repo).
//
// Everything else, bsky.social included, is an ordinary public account. Since
// the spaces public beta (1 Dec 2026) Bluesky's own PDSes implement
// com.atproto.space.* too, so "the PDS supports spaces" no longer implies "this
// account keeps its diary in a space": this allowlist is the ONLY thing that
// moves an account's diary into a space. Extend without a rebuild via
// SPACES_PDS_HOSTS (comma-separated hostnames).
//
// spaces-alpha.host.bsky.network is Bluesky's hosted alpha sandbox. Bluesky
// has said it will be shut down eventually and named no dedicated beta host
// (spaces are enabled on its regular PDSes instead); it stays listed so its
// accounts keep failing closed rather than silently going public.
const SPACES_HOSTS = new Set(
  [
    "pds.sims.computer",
    "spaces-alpha.host.bsky.network",
    ...(process.env.SPACES_PDS_HOSTS ?? "").split(","),
  ]
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);

export function isSpacesHost(host: string): boolean {
  return SPACES_HOSTS.has(host.toLowerCase());
}

export function isSpacesPdsUrl(pdsUrl: string | null | undefined): boolean {
  if (!pdsUrl) return false;
  try {
    return isSpacesHost(new URL(pdsUrl).host);
  } catch {
    return false;
  }
}

// Whether this session's account keeps its diary in a space. Set at sign-in;
// sessions from before `spacesExpected` existed fall back to the OAuth client
// the login route picked (it picks "spaces" only for allowlisted hosts) or the
// stored PDS URL (app-password sessions). Neither needs a network call.
export function spacesExpectedFor(session: AppSession): boolean {
  if (session.spacesExpected !== undefined) return session.spacesExpected;
  return session.oauthClient === "spaces" || isSpacesPdsUrl(session.pdsUrl);
}
