import { extraSpacesHosts } from "../config.ts";

// PDS hosts tvlog uses permissioned spaces on. Shared by the login route
// (which picks the spaces OAuth client for these hosts), sign-in (which only
// probes/ensures spaces for these hosts) and the routing layer (which fails
// closed for these hosts: their diary must never fall back to the public repo).
//
// Everything else, bsky.social included, is an ordinary public account. Since
// the spaces public beta (1 Dec 2026) Bluesky's own PDSes implement
// com.atproto.space.* too, so "the PDS supports spaces" no longer implies "this
// account keeps its diary in a space". Since the private-notes change the
// account's own at.stim.tv.settings record decides (./diaryMode); this list is
// only the fallback for an account with no such record, which keeps the
// accounts already on pds.sims.computer in their space. Extend without a
// rebuild via SPACES_PDS_HOSTS (comma-separated hostnames).
//
// spaces-alpha.host.bsky.network is Bluesky's hosted alpha sandbox. Bluesky
// has said it will be shut down eventually and named no dedicated beta host
// (spaces are enabled on its regular PDSes instead); it stays listed so its
// accounts keep failing closed rather than silently going public.
const SPACES_HOSTS = new Set(
  [
    "pds.sims.computer",
    "spaces-alpha.host.bsky.network",
    ...extraSpacesHosts(),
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

// Whether this session's account keeps its whole diary in a space: the
// diary mode cached in the session (./diaryMode — the account's settings
// record, or this host list when it has none). Sessions from before the mode
// existed fall back to the flag sign-in set, then to the OAuth client the
// login route picked or the stored PDS URL (app-password sessions). None of
// it needs a network call; resolveRouting refreshes the mode first.
export function spacesExpectedFor(session: {
  // The AppSession fields read here (src/lib/session.ts); structural, so this
  // module doesn't import the session (which imports ./diaryMode, which imports this).
  diaryMode?: { diaryLocation: string };
  spacesExpected?: boolean;
  oauthClient?: string;
  pdsUrl?: string;
}): boolean {
  if (session.diaryMode) return session.diaryMode.diaryLocation === "space";
  if (session.spacesExpected !== undefined) return session.spacesExpected;
  return session.oauthClient === "spaces" || isSpacesPdsUrl(session.pdsUrl);
}
