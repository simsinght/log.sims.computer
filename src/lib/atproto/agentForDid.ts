/**
 * An agent for `did` from its stored sign-in, outside any request: the OAuth
 * session (src/lib/atproto/oauth.ts), else the latest app-password tokens
 * (./passwordTokens). Null when there is none or it can't be resumed. For
 * background work done on the account's behalf (friends-only notes keeping
 * the member list, an import resuming after a restart).
 */
import { Agent, AtpAgent } from "@atproto/api";
import { getSessionOAuthClient } from "@/lib/atproto/oauth";
import { latestPasswordSession, savePasswordSession, forgetPasswordSession } from "@/lib/atproto/passwordTokens";
import { resolveIdentity } from "@/lib/atproto/identity";
import { guardedFetch } from "@/lib/net/safeFetch";

export async function agentForDid(did: string): Promise<Agent | null> {
  try {
    const { client } = await getSessionOAuthClient(did, undefined);
    const session = await client.restore(did);
    return new Agent(session);
  } catch {
    // no OAuth session (or it can't refresh); try app-password tokens
  }
  const saved = latestPasswordSession(did);
  if (!saved) return null;
  try {
    const { pdsUrl } = await resolveIdentity(did);
    const agent = new AtpAgent({
      service: pdsUrl,
      fetch: guardedFetch,
      persistSession: (evt, data) => {
        if ((evt === "create" || evt === "update") && data?.did === did) savePasswordSession(data);
        else if (evt === "expired") forgetPasswordSession(did);
      },
    });
    await agent.resumeSession(saved);
    return agent;
  } catch {
    return null;
  }
}
