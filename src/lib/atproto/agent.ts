import { cache } from "react";
import { Agent, AtpAgent } from "@atproto/api";
import { getSession } from "@/lib/session";
import { guardedFetch } from "@/lib/net/safeFetch";
import { getSessionOAuthClient } from "@/lib/atproto/oauth";
import {
  TokenInvalidError,
  TokenRefreshError,
  TokenRevokedError,
} from "@atproto/oauth-client-node";
import {
  SessionUnavailableError,
  classifyRestoreError,
  sessionIsGone,
} from "@/lib/atproto/restoreErrors";
import { count } from "@/lib/metrics/counters";
import { errName } from "@/lib/errors";
import { oauthErrorFields } from "@/lib/atproto/oauthErrorReason";
import { noteImportVisit } from "@/lib/import/visit";
import {
  forgetPasswordSession,
  latestPasswordSession,
  savePasswordSession,
} from "@/lib/atproto/passwordTokens";

// Memoised per server render (React cache): a page guard and the page body
// share one restore instead of resuming the session twice. Outside a render
// (route handlers) it is a plain call.
export const getAuthedAgent = cache(async function getAuthedAgent(): Promise<Agent | null> {
  const session = await getSession();
  if (!session.did) return null;

  if (session.method === "oauth") {
    try {
      // The client that issued the stored session (recorded with it), not the
      // host this request came in on: the cookie may be on host A while the
      // account's newest grant was made through host B (or B's spaces client).
      const { client } = await getSessionOAuthClient(session.did, session.oauthClient);
      const oauthSession = await client.restore(session.did);
      const agent = new Agent(oauthSession);
      // A stored import waiting for this account resumes now (a Set lookup).
      noteImportVisit(session.did, agent);
      return agent;
    } catch (err) {
      const kind = classifyRestoreError(err, { TokenRefreshError, TokenRevokedError, TokenInvalidError });
      count(`auth.restoreFailed.${kind}`);
      if (!sessionIsGone(kind)) {
        // Passing (the PDS or its authorization server unreachable, slow or
        // answering 5xx): the stored session is still there, so the cookie
        // stays and the caller shows "try again" (/api/auth/expired).
        // Clearing it here used to sign people out over a blip.
        console.error("[agent] oauth session restore failed; keeping the session", { kind, ...oauthErrorFields(err) });
        throw new SessionUnavailableError(kind, { cause: err });
      }
      // A cookie the server can't back is a signed-out user, not an error:
      // the session was revoked or its refresh refused, or (without
      // TVLOG_DATA_DIR) the in-memory store was wiped by a restart ("session
      // was deleted by another process" on restore).
      console.error("[agent] oauth session restore failed; treating as signed out", { kind, ...oauthErrorFields(err) });
      try {
        session.destroy();
        count(`auth.cookieCleared.${kind}`);
      } catch {
        // Server components can't modify cookies; the cookie then dies on the
        // next route-handler request instead.
      }
      return null;
    }
  }

  if (session.method === "app_password" && session.atpSession && session.pdsUrl) {
    const did = session.did;
    // resumeSession() always refreshes, rotating the refresh token; keep the
    // newest tokens server-side (./passwordTokens) and resume from them.
    const agent = new AtpAgent({
      service: session.pdsUrl,
      fetch: guardedFetch,
      persistSession: (evt, data) => {
        if ((evt === "create" || evt === "update") && data?.did === did) {
          savePasswordSession(data);
        } else if (evt === "expired") {
          forgetPasswordSession(did);
        }
      },
    });
    const start =
      latestPasswordSession(did) ??
      (session.atpSession.did === did ? session.atpSession : null);
    if (!start) return null;
    try {
      await agent.resumeSession(start);
      noteImportVisit(did, agent);
      return agent;
    } catch (err) {
      // A transient failure (network) leaves the session in place; surface it
      // as before rather than signing the user out over a blip.
      if (agent.session) throw err;
      console.error(
        "[agent] app-password session resume failed; treating as signed out",
        // The name, status and XRPC code: a PDS's message can name the account.
        { error: errName(err) },
      );
      try {
        session.destroy();
      } catch {
        // Server components can't modify cookies (see above).
      }
      return null;
    }
  }

  return null;
});
