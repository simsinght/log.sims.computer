/**
 * The account a signed-out page names, from the appview index only (see
 * ./signedOut.ts): a DID or a handle as the index last saw it, never resolved
 * on the network. Kept apart from ./signedOut.ts so the link-preview data
 * (src/lib/preview/data.ts) can use it without the profile readers.
 */
import { getStore } from "@/lib/appview/service";
import { indexedDisplayName } from "@/lib/displayNameServer";
import { friendName } from "@/lib/friends/feed";
import { handleAsName } from "@/lib/displayName";

export interface PublicActor {
  did: string;
  handle: string | null;
  name: string;
  avatar: string | null;
}

const DID_RE = /^did:(?:plc:[a-z2-7]{24}|web:[a-zA-Z0-9.%-]{1,253})$/;
const HANDLE_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * The indexed account `input` names (a DID, or a handle as the index last saw
 * it), with its public-diary check: null for anything else, the same null
 * for an unknown account, a malformed name and an account whose diary is
 * kept in a space.
 */
export function publicActor(input: string): PublicActor | null {
  let st;
  try {
    st = getStore();
  } catch {
    return null;
  }
  if (!st) return null;
  const s = input.trim().replace(/^@/, "");
  const acct = DID_RE.test(s) ? st.getAccount(s) : HANDLE_RE.test(s.toLowerCase()) ? st.accountByHandle(s.toLowerCase()) : null;
  if (!acct || acct.routing !== "public") return null;
  const profile = st.networkProfiles([acct.did]).get(acct.did) ?? null;
  const handle = acct.handle && acct.handle !== acct.did ? acct.handle : (profile?.handle ?? null);
  return {
    did: acct.did,
    handle,
    name: indexedDisplayName(acct.did) ?? friendName(profile) ?? handleAsName(handle) ?? "Someone",
    avatar: profile?.avatar ?? null,
  };
}

