/**
 * Whether this session can write (and read) friends-only notes: the
 * FriendsRoute routing hands to the note writers and the editors.
 *
 *  - OAuth: the token's granted scope says it (scopeHasFriendsGrant, no
 *    network): with the grant "ok"; without it "reauth" (a default-client
 *    token, or a spaces token consented before the permission set gained the
 *    friends entry). A token whose scope can't be read is probed.
 *  - App password: probed (getSpace on the account's own friends space).
 *    The spaces beta refuses app passwords, so this is "unavailable" in
 *    practice; a full-password session (the probe accounts) passes.
 *  - A PDS that plainly lacks spaces (the unauthenticated check): every
 *    session "unavailable", so nobody is sent to sign in for nothing.
 *  - Asked to sign in again for this within the last day and the grant
 *    still isn't there (the permission set isn't published with it yet):
 *    "unavailable" instead of the same sign-in again.
 *
 * Never throws: a failure reads as "unavailable" for this request.
 */
import type { Agent } from "@atproto/api";
import type { AppSession } from "@/lib/session";
import type { FriendsRoute } from "@/lib/atproto/privateNotes";
import { friendsSpaceUri, probeFriendsSpace, spacesSupportFor } from "@/lib/atproto/spaces";
import { grantedScope } from "@/lib/atproto/listCopy";
import { accessFromScope } from "./core";
import { resolveIdentity } from "@/lib/atproto/identity";

const PROBE_TTL_MS = 10 * 60_000;
const UNKNOWN_TTL_MS = 60_000;

const g = globalThis as unknown as { __tvlogFriendsProbe?: Map<string, { ok: boolean; at: number; ttl: number }> };
const probes = (g.__tvlogFriendsProbe ??= new Map());

async function probed(agent: Agent, did: string): Promise<boolean> {
  const hit = probes.get(did);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.ok;
  const r = await probeFriendsSpace(agent, did);
  const ok = r === "exists" || r === "missing";
  probes.set(did, { ok, at: Date.now(), ttl: r === "unknown" ? UNKNOWN_TTL_MS : PROBE_TTL_MS });
  return ok;
}

/** Forget a cached probe (after a sign-in or a space change). */
export function forgetFriendsProbe(did: string): void {
  probes.delete(did);
}

export async function friendsRouteFor(agent: Agent, session: AppSession): Promise<FriendsRoute | undefined> {
  const did = agent.did;
  if (!did) return undefined;
  const spaceUri = friendsSpaceUri(did);
  try {
    const pdsUrl = session.pdsUrl ?? (await resolveIdentity(did)).pdsUrl;
    if ((await spacesSupportFor(pdsUrl)) === "unsupported") return { spaceUri, access: "unavailable" };
    const a = accessFromScope(
      session.method === "oauth" ? await grantedScope(agent) : undefined,
      did,
      session,
    );
    if (a !== "probe") return { spaceUri, access: a };
    return { spaceUri, access: (await probed(agent, did)) ? "ok" : "unavailable" };
  } catch {
    return { spaceUri, access: "unavailable" };
  }
}
