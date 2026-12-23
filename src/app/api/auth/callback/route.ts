import { NextRequest, NextResponse } from "next/server";
import { getStore } from "@/lib/appview/service";
import { isFirstSignIn } from "@/lib/welcome";
import { Agent } from "@atproto/api";
import { getOAuthClient, resolveCallbackClient } from "@/lib/atproto/oauth";
import { decodeSignInState, shouldRetryBasic } from "@/lib/atproto/grantFallback";
import { oauthErrorCode, oauthErrorFields } from "@/lib/atproto/oauthErrorReason";
import { resolveIdentity } from "@/lib/atproto/identity";
import { initSpacesForSession } from "@/lib/atproto/spaces";
import { refreshSessionMode } from "@/lib/atproto/diaryMode";
import { fetchPublicProfile } from "@/lib/atproto/publicProfile";
import { getSession } from "@/lib/session";
import { requestOrigin } from "@/lib/requestOrigin";
import {
  NEXT_COOKIE,
  UPGRADE_COOKIE,
  UPGRADE_PURPOSE_COOKIE,
  parseUpgradePurpose,
  safeNextPath,
  loginErrorPath,
} from "@/lib/authGate";
import { scopeCanKeepListsIn, scopeHasFriendsGrant } from "@/lib/atproto/scopes";
import { forgetFriendsProbe } from "@/lib/friendsNotes/access";
import { tiers } from "@/lib/tiers/server";
import { enableFriendsNotes, enablePrivateNotes } from "@/lib/privateNotesSettings";

function clearFlowCookies(res: NextResponse): NextResponse {
  res.cookies.delete({ name: NEXT_COOKIE, path: "/api/auth/" });
  res.cookies.delete({ name: UPGRADE_COOKIE, path: "/api/auth/" });
  res.cookies.delete({ name: UPGRADE_PURPOSE_COOKIE, path: "/api/auth/" });
  return res;
}

export const runtime = "nodejs";

// The granted scope of a just-made OAuth session (without refreshing).
async function tokenScope(oauthSession: { getTokenInfo?: (refresh?: boolean) => Promise<{ scope?: string }> }): Promise<string | undefined> {
  try {
    return (await oauthSession.getTokenInfo?.(false))?.scope;
  } catch {
    return undefined;
  }
}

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
  const purpose = parseUpgradePurpose(request.cookies.get(UPGRADE_PURPOSE_COOKIE)?.value);

  try {
    const client = await getOAuthClient(tag, clientOrigin);
    const { session: oauthSession, state: appState } = await client.callback(params);
    const signIn = decodeSignInState(appState);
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
    // First sign-in here? Decided before admitSignIn records the account.
    const seenBefore = t.hasSeen(did) || !!getStore()?.getAccount(did);
    if (t.admitSignIn(did, handle) === "refused") {
      console.info("[callback] new guest refused: guest ceiling reached");
      await oauthSession.signOut().catch(() => {});
      return NextResponse.redirect(new URL(loginErrorPath("closed"), origin), {
        status: 302,
      });
    }

    const session = await getSession();
    const sameAccount = session.did === did;
    if (isFirstSignIn({ seenBefore, indexed: false, refused: false })) session.welcome = true;
    else if (!sameAccount) session.welcome = undefined;
    session.did = did;
    session.handle = handle ?? did;
    session.method = "oauth";
    session.oauthClient = tag;
    // What the account's own setup calls for (./grantFallback SignInState):
    // every sign-in now uses the spaces client, so the client alone no longer
    // says whether this account keeps anything in a space. Older flows
    // (no state) keep the old meaning.
    session.spacesIntent = signIn ? signIn.intent === "spaces" : tag === "spaces";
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
    // Friends-only notes need the newer grant: note whether this token has
    // it, so an upgrade that came back without it (the permission set not
    // yet published with it) isn't offered again straight away.
    forgetFriendsProbe(did);
    const scope = await tokenScope(oauthSession);
    const friendsGranted = scopeHasFriendsGrant(scope, did);
    if (friendsGranted) session.friendsGrantMissingAt = undefined;
    else if (upgradeDid === did && purpose !== "private" && purpose !== "lists") session.friendsGrantMissingAt = Date.now();
    // Friends / Private lists: the list collections in both space entries.
    // A sign-in made for them that comes back without them (the permission
    // set not yet republished) makes them "unavailable" for a day instead
    // of offering the same sign-in again (src/lib/ownLists.ts).
    const listsGranted = scopeCanKeepListsIn(scope, did, "friends") && scopeCanKeepListsIn(scope, did, "private");
    if (listsGranted) session.listsGrantMissingAt = undefined;
    else if (upgradeDid === did && purpose === "lists") session.listsGrantMissingAt = Date.now();

    if (upgradeDid && purpose === "lists") {
      await session.save();
      console.info("[callback] lists upgrade", { result: upgradeDid === did && tag === "spaces" && listsGranted ? "granted" : "missing" });
      const back = safeNextPath(request.cookies.get(NEXT_COOKIE)?.value) ?? "/";
      return clearFlowCookies(NextResponse.redirect(new URL(back, origin), { status: 302 }));
    }

    if (upgradeDid && purpose !== "private") {
      // Friends-only notes: Settings' Friends ("friends"), or an editor /
      // show page that only wanted the grant ("grant").
      let result: string;
      if (upgradeDid !== did || tag !== "spaces") result = "error";
      else if (!friendsGranted) result = "friends-unavailable";
      else if (purpose === "friends") result = await enableFriendsNotes(agent, session);
      else result = "granted";
      await session.save();
      console.info("[callback] friends notes upgrade", { result });
      const back =
        purpose === "grant"
          ? (safeNextPath(request.cookies.get(NEXT_COOKIE)?.value) ?? "/")
          : `/settings?notes=${result}`;
      return clearFlowCookies(NextResponse.redirect(new URL(back, origin), { status: 302 }));
    }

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
    // A reason and status only: the error's message can name the handle,
    // the PDS or the issuer (src/lib/atproto/oauthErrorReason.ts).
    console.error("[callback] oauth callback failed", oauthErrorFields(err));
    // A full-grant sign-in the account's server turned down after the
    // redirect: start the same sign-in again with the basic grant (notes then
    // stay Public until a later "Sign in" for Friends / Private). Not for
    // "Deny", and not in the middle of an upgrade.
    const failed = decodeSignInState((err as { state?: unknown })?.state as string | undefined);
    if (shouldRetryBasic(params.get("error"), failed, !!upgradeDid)) {
      console.warn("[callback] full grant refused after redirect; retrying with the basic grant", {
        error: oauthErrorCode(params.get("error")),
      });
      const retry = new URLSearchParams({ handle: failed.retry, basic: "1" });
      const next = safeNextPath(request.cookies.get(NEXT_COOKIE)?.value);
      if (next) retry.set("next", next);
      return NextResponse.redirect(new URL(`/api/auth/login?${retry}`, origin), { status: 302 });
    }
    if (upgradeDid) {
      // Consent declined (or the flow failed) while turning private notes
      // on: the existing session and its token are untouched, notes stay
      // public. Back to Settings with one calm line.
      const declined = params.has("error");
      const back =
        purpose === "grant" || purpose === "lists"
          ? (safeNextPath(request.cookies.get(NEXT_COOKIE)?.value) ?? "/")
          : `/settings?notes=${declined ? (purpose === "friends" ? "friends-declined" : "declined") : "error"}`;
      return clearFlowCookies(NextResponse.redirect(new URL(back, origin), { status: 302 }));
    }
    return NextResponse.redirect(new URL(loginErrorPath("oauth"), origin), {
      status: 302,
    });
  }
}
