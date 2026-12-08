import { NextRequest, NextResponse } from "next/server";
import { Agent } from "@atproto/api";
import { getOAuthClient, resolveCallbackClient } from "@/lib/atproto/oauth";
import { resolveIdentity } from "@/lib/atproto/identity";
import { initSpacesForSession } from "@/lib/atproto/spaces";
import { refreshSessionMode } from "@/lib/atproto/diaryMode";
import { fetchPublicProfile } from "@/lib/atproto/publicProfile";
import { getSession } from "@/lib/session";
import { requestOrigin } from "@/lib/requestOrigin";
import { NEXT_COOKIE, UPGRADE_COOKIE, safeNextPath } from "@/lib/authGate";
import { tiers } from "@/lib/tiers/server";
import { enablePrivateNotes } from "@/lib/privateNotesSettings";

function clearFlowCookies(res: NextResponse): NextResponse {
  res.cookies.delete({ name: NEXT_COOKIE, path: "/api/auth/" });
  res.cookies.delete({ name: UPGRADE_COOKIE, path: "/api/auth/" });
  return res;
}

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const params = new URL(request.url).searchParams;
  // The wire `state` is the SDK's nonce; recover (single-use) which client —
  // host and tag — started this flow so the code is exchanged with that same
  // client_id. The session store then records that client with the tokens.
  const origin = await requestOrigin();
  const { origin: clientOrigin, tag } = resolveCallbackClient(
    params.get("state"),
    origin,
  );
  // Set by /api/auth/upgrade (to the DID being upgraded): this callback ends
  // a "turn private notes on" re-authorization, not a sign-in.
  const upgradeDid = request.cookies.get(UPGRADE_COOKIE)?.value || null;

  try {
    const client = await getOAuthClient(tag, clientOrigin);
    const { session: oauthSession } = await client.callback(params);
    const did = oauthSession.did;

    let handle: string | null = null;
    let pdsUrl: string | null = null;
    try {
      ({ handle, pdsUrl } = await resolveIdentity(did));
    } catch {
      handle = null;
    }

    // The guest ceiling, authoritatively: a new guest past it is refused and
    // the grant just made is revoked, so no session is left behind. Friends
    // and returning guests are unaffected. (The handle here is only used to
    // match friends.json `deny` entries, which can only take access away.)
    const t = tiers();
    if (t.admission(did, handle) === "refused") {
      await t.refreshForSignIn(did, handle);
    }
    if (t.admitSignIn(did, handle) === "refused") {
      console.info("[callback] new guest refused: guest ceiling reached");
      await oauthSession.signOut().catch(() => {});
      return NextResponse.redirect(new URL("/login?error=closed", origin), {
        status: 302,
      });
    }

    const session = await getSession();
    const sameAccount = session.did === did;
    session.did = did;
    session.handle = handle ?? did;
    session.method = "oauth";
    session.oauthClient = tag;
    if (pdsUrl) session.pdsUrl = pdsUrl;
    else if (!sameAccount) session.pdsUrl = undefined;
    // Drop any capability cached under a previous identity on this cookie before
    // re-probing, so a stale flag (or a stale "needs re-auth") can never cross
    // accounts or survive a re-login through the spaces client.
    session.spacesCapable = undefined;
    session.spacesUnauthorized = undefined;
    // Where the diary and notes live: the account's settings record, read
    // now. A previous mode of the SAME account stays as the fallback if the
    // read fails (never downgraded); another account's never carries over.
    if (!sameAccount) session.diaryMode = undefined;
    const mode = await refreshSessionMode(session, { force: true });
    // Whole diary in a space: routing fails closed for this account.
    session.spacesExpected = mode.diaryLocation === "space";
    const agent = new Agent(oauthSession);
    const [profile] = await Promise.all([
      fetchPublicProfile(did),
      initSpacesForSession(agent, session),
    ]);
    session.displayName = profile.displayName;
    session.avatar = profile.avatar;

    if (upgradeDid) {
      // Finishing "turn private notes on": only for the account that asked,
      // and only with a token from the spaces client.
      const result =
        upgradeDid === did && tag === "spaces"
          ? await enablePrivateNotes(agent, session)
          : "error";
      await session.save();
      console.info("[callback] private notes upgrade", { result });
      return clearFlowCookies(
        NextResponse.redirect(new URL(`/settings?notes=${result}`, origin), {
          status: 302,
        }),
      );
    }
    await session.save();

    // Back to where the auth gate sent us from (same-origin path only).
    const next = safeNextPath(request.cookies.get(NEXT_COOKIE)?.value) ?? "/";
    return clearFlowCookies(
      NextResponse.redirect(new URL(next, origin), { status: 302 }),
    );
  } catch (err) {
    const e = err as { status?: number; error?: string; message?: string };
    console.error("[callback] oauth callback failed", {
      status: e?.status,
      error: e?.error,
      message: e?.message,
    });
    if (upgradeDid) {
      // Consent declined (or the flow failed) while turning private notes
      // on: the existing session and its token are untouched, notes stay
      // public. Back to Settings with one calm line.
      const declined = params.has("error");
      return clearFlowCookies(
        NextResponse.redirect(
          new URL(`/settings?notes=${declined ? "declined" : "error"}`, origin),
          { status: 302 },
        ),
      );
    }
    return NextResponse.redirect(new URL("/login?error=oauth", origin), {
      status: 302,
    });
  }
}
