import { getStore } from "@/lib/appview/service";
import { isFirstSignIn } from "@/lib/welcome";
import { AtpAgent } from "@atproto/api";
import { resolveIdentity } from "@/lib/atproto/identity";
import { guardedFetch } from "@/lib/net/safeFetch";
import { initSpacesForSession } from "@/lib/atproto/spaces";
import { refreshSessionMode } from "@/lib/atproto/diaryMode";
import { fetchPublicProfile } from "@/lib/atproto/publicProfile";
import { getSession } from "@/lib/session";
import { savePasswordSession } from "@/lib/atproto/passwordTokens";
import { CLOSED_MESSAGE, tiers } from "@/lib/tiers/server";

export async function establishPasswordSession(
  handle: string,
  password: string,
): Promise<{ did: string; handle: string }> {
  const { pdsUrl } = await resolveIdentity(handle);
  const agent = new AtpAgent({ service: pdsUrl, fetch: guardedFetch });
  await agent.login({ identifier: handle, password });

  if (!agent.session) {
    throw new Error("Login did not establish a session");
  }

  // The guest ceiling (as in the OAuth callback): a new guest past it is
  // refused before anything is saved, and the PDS session just made is ended.
  const t = tiers();
  const did = agent.session.did;
  if (t.admission(did, agent.session.handle) === "refused") {
    await t.refreshForSignIn(did, agent.session.handle);
  }
  // First sign-in here? Decided before admitSignIn records the account.
  const seenBefore = t.hasSeen(did) || !!getStore()?.getAccount(did);
  if (t.admitSignIn(did, agent.session.handle) === "refused") {
    console.info("[password-login] new guest refused: guest ceiling reached");
    await agent.logout().catch(() => {});
    throw new Error(CLOSED_MESSAGE);
  }

  const session = await getSession();
  const sameAccount = session.did === agent.session.did;
  if (isFirstSignIn({ seenBefore, indexed: false, refused: false })) session.welcome = true;
  else if (!sameAccount) session.welcome = undefined;
  session.did = agent.session.did;
  session.handle = agent.session.handle;
  session.method = "app_password";
  session.pdsUrl = pdsUrl;
  session.atpSession = agent.session;
  // Drop any capability cached under a previous identity on this cookie before
  // re-probing, so a stale flag can never cross accounts.
  session.spacesCapable = undefined;
  session.spacesUnauthorized = undefined;
  // Where the diary and notes live (the account's settings record, or the
  // host list without one). A mode cached for another account never carries
  // over; the same account's stays as the fallback if the read fails.
  if (!sameAccount) session.diaryMode = undefined;
  // Read through a plain copy (no save): nothing is kept until the checks
  // below pass.
  const modeHolder = { did: session.did, pdsUrl, diaryMode: session.diaryMode };
  const mode = await refreshSessionMode(modeHolder, { force: true });
  session.diaryMode = modeHolder.diaryMode;
  session.spacesExpected = mode.diaryLocation === "space";
  const [profile] = await Promise.all([
    fetchPublicProfile(agent.session.did),
    initSpacesForSession(agent, session),
  ]);
  // An allowlisted spaces host keeps the diary in a private space, and the
  // spaces beta refuses app-password sessions on every space route ("Bad token
  // scope"). Such a session could never read or write the diary (routing fails
  // closed rather than fall back to the public repo), so refuse the sign-in
  // here with a clear pointer to OAuth instead of signing in to an app that
  // errors on every log. Nothing has been saved yet: the cookie and the stored
  // tokens stay as they were.
  if (session.spacesExpected && session.spacesUnauthorized) {
    throw new Error(
      "Your diary is kept in a private space on your PDS, and app passwords " +
        "can't access spaces. Sign in with your handle above instead.",
    );
  }

  // A fresh sign-in supersedes any tokens kept from an earlier one.
  savePasswordSession(agent.session);

  session.displayName = profile.displayName;
  session.avatar = profile.avatar;
  await session.save();

  return { did: agent.session.did, handle: agent.session.handle };
}
