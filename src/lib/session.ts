import { cookies } from "next/headers";
import { getIronSession, type IronSession } from "iron-session";
import { sessionOptions } from "@/lib/sessionOptions";
import type { AtpSessionData } from "@atproto/api";
import type { OAuthClientTag } from "@/lib/atproto/oauth";
import type { CachedMode } from "@/lib/atproto/diaryMode";

export type AuthMethod = "oauth" | "app_password";

export interface AppSession {
  did?: string;
  handle?: string;
  method?: AuthMethod;
  pdsUrl?: string;
  // Public profile bits captured at sign-in for the device's remembered
  // account ("Continue as" on /login). Non-secret; may be absent.
  displayName?: string;
  avatar?: string;
  atpSession?: AtpSessionData;
  // Which OAuth client issued this session's token, so it is restored with the
  // matching client_id. Undefined for legacy sessions and app-password logins;
  // treated as "default".
  oauthClient?: OAuthClientTag;
  // Whether the account's own setup calls for spaces (a diary or notes kept
  // in a space, or a spaces host) as judged at sign-in. Every sign-in uses
  // the spaces client since the full grant went up front, so oauthClient no
  // longer implies it. Undefined on older cookies: oauthClient === "spaces"
  // meant this then.
  spacesIntent?: boolean;
  // Whether tvlog can use spaces for this account: probed once at sign-in for
  // an allowlisted spaces host; set false without a probe for everyone else
  // (bsky.social included, though its PDS implements spaces since the beta).
  // Undefined until a definitive answer is known.
  spacesCapable?: boolean;
  // Set when the PDS supports spaces but this session's token lacks the space
  // scope (an old transition:generic token, or an app-password session, which
  // the spaces beta refuses outright). The UI prompts the user to sign out and
  // back in with OAuth to pick up the spaces client's grants.
  spacesUnauthorized?: boolean;
  // Whether this account keeps its whole diary in a space: derived from
  // `diaryMode` (diaryLocation "space") whenever that is set; older cookies
  // carry the value sign-in took from the host list. Such an account's diary
  // is private by design, so routing fails closed for it: if spaces can't be
  // confirmed, diary operations error rather than fall back to the public repo.
  // False/undefined (bsky.social etc.) keeps the plain public behaviour.
  spacesExpected?: boolean;
  // The last good read of the account's at.stim.tv.settings/self (or of its
  // absence): where the diary and the notes live. See ./atproto/diaryMode.
  // Refreshed at sign-in, after a Settings change and every few minutes;
  // a failed read never replaces it.
  diaryMode?: CachedMode;
  // When a sign-in made to allow friends-only notes still came back without
  // the friends grant (the permission set published without it yet). Until
  // a day has passed, Friends reads as unavailable rather than offering the
  // same sign-in again (src/lib/friendsNotes/access.ts).
  friendsGrantMissingAt?: number;
  // The same for Friends / Private lists (the list collections in the
  // friends and diary entries of the permission set): src/lib/ownLists.ts.
  listsGrantMissingAt?: number;
  // The account's FIRST sign-in to this server (src/lib/welcome.ts): set at
  // sign-in, consumed by /api/welcome/start (the home sends it there once).
  welcome?: boolean;
  // /welcome's one list read is allowed until this time (set when the
  // welcome starts, cleared by the read).
  welcomeUntil?: number;
}

export { sessionOptions } from "@/lib/sessionOptions";

export async function getSession(): Promise<IronSession<AppSession>> {
  const cookieStore = await cookies();
  return getIronSession<AppSession>(cookieStore, sessionOptions);
}
