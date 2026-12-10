/**
 * Turning private notes on and off: the account's public
 * at.stim.tv.settings/self record, written only after the space side is
 * confirmed (turning on), and the session's cached diary mode with it.
 *
 * On: the session's token must come from the spaces client (Settings sends
 * a default-client session through /api/auth/upgrade first). Then, in order:
 * the authenticated capability probe, ensure the diary space, check the
 * token's grant covers at.stim.tv.note, and only then write
 * noteVisibility "private". Any step short of that leaves the setting public.
 *
 * Off: writes noteVisibility "public". Notes already kept private stay in
 * the space and keep showing (routing still reads them while the token can
 * reach the space); nothing is moved.
 */
import type { Agent } from "@atproto/api";
import {
  PUBLIC_REPO,
  getRecord,
  putRecord,
} from "@/lib/atproto/write";
import {
  SETTINGS_COLLECTION,
  SETTINGS_RKEY,
  refreshSessionMode,
  rememberMode,
  type CachedMode,
  type NoteVisibility,
} from "@/lib/atproto/diaryMode";
import {
  detectSpacesCapability,
  diarySpaceUri,
  ensureDiarySpace,
  isScopeError,
} from "@/lib/atproto/spaces";
import { errFields } from "@/lib/errors";
import { getPrivateNote } from "@/lib/atproto/privateNotes";
import type { AppSession } from "@/lib/session";
import { friendsRouteFor } from "@/lib/friendsNotes/access";
import { ensureFriendsSpaceFor } from "@/lib/friendsNotes/server";

type SettingsSession = AppSession & { save?: () => Promise<void> };

export type EnableResult =
  | "on"
  | "friends"
  | "friends-unavailable"
  | "unsupported"
  | "unauthorized"
  | "app-password"
  | "whole-diary"
  | "error";

// One calm line per outcome, for Settings (?notes=<result>).
export const NOTES_MESSAGES: Record<string, string> = {
  friends: "New notes are for friends now. Earlier notes stay where they are.",
  "friends-unavailable": "Friends-only notes aren't available yet. Notes stay as they were.",
  "friends-declined": "Friends-only notes weren't turned on: access wasn't granted.",
  on: "Notes are private now. Logs and earlier notes stay public.",
  off: "New notes are public. Earlier notes stay where they are.",
  declined: "Private notes weren't turned on: access wasn't granted.",
  unsupported: "Your PDS can't keep private notes, so notes stay public.",
  unauthorized: "Your PDS didn't give tvlog access, so notes stay public.",
  "app-password": "Private notes need handle sign-in, not an app password.",
  "whole-diary": "Your whole diary is already private.",
  error: "Couldn't turn on private notes. Try again in a moment.",
};

export class SettingsError extends Error {
  status: number;
  constructor(message: string, status = 503) {
    super(message);
    this.name = "SettingsError";
    this.status = status;
  }
}

/**
 * Writes noteVisibility to the account's settings record (keeping any other
 * field it has) and caches the new mode in the session and this process.
 * Refuses when the current mode can't be read, or the whole diary is in a
 * space (this setting is for repo diaries).
 */
export async function writeNoteVisibility(
  agent: Agent,
  session: SettingsSession,
  visibility: NoteVisibility,
): Promise<CachedMode> {
  const did = agent.did;
  if (!did) throw new SettingsError("Not authenticated", 401);
  const mode = await refreshSessionMode(session, { force: true });
  if (!mode.verified) {
    throw new SettingsError(
      "Couldn't read your current settings from your PDS, so nothing changed. Try again in a moment.",
      503,
    );
  }
  if (mode.diaryLocation === "space") {
    throw new SettingsError(NOTES_MESSAGES["whole-diary"], 409);
  }
  const existing = await getRecord(agent, PUBLIC_REPO, {
    repo: did,
    collection: SETTINGS_COLLECTION,
    rkey: SETTINGS_RKEY,
  });
  const record: Record<string, unknown> = {
    ...(existing?.value ?? {}),
    $type: SETTINGS_COLLECTION,
    diaryLocation: "repo",
    noteVisibility: visibility,
  };
  await putRecord(agent, PUBLIC_REPO, {
    repo: did,
    collection: SETTINGS_COLLECTION,
    rkey: SETTINGS_RKEY,
    record,
    validate: false,
  });
  const cached: CachedMode = {
    diaryLocation: "repo",
    noteVisibility: visibility,
    source: "record",
    checkedAt: Date.now(),
  };
  rememberMode(did, cached);
  session.diaryMode = cached;
  session.spacesExpected = false;
  try {
    await session.save?.();
  } catch {
    // read-only cookie context; the process cache has it
  }
  return cached;
}

/**
 * Turns private notes on for a session whose token came from the spaces
 * client (see the module header). Never throws; the answer is one of
 * EnableResult, and anything but "on" leaves the setting as it was.
 */
export async function enablePrivateNotes(
  agent: Agent,
  session: SettingsSession,
): Promise<EnableResult> {
  const did = agent.did;
  if (!did) return "error";
  if (session.method !== "oauth") return "app-password";
  try {
    const { capable, definitive, unauthorized, error } =
      await detectSpacesCapability(agent, did);
    if (!definitive) {
      console.error("[privateNotes] capability probe inconclusive", errFields(error));
      return "error";
    }
    session.spacesCapable = capable;
    session.spacesUnauthorized = unauthorized ?? false;
    if (!capable) return "unsupported";
    if (unauthorized) return "unauthorized";

    await ensureDiarySpace(agent, did);

    // Does this token's grant cover at.stim.tv.note? (A permission set
    // published before notes existed gives a diary grant without it.) A
    // read of a key that needn't exist: a scope rejection means no; a
    // missing record, or a client error that isn't about scope, means yes.
    try {
      await getPrivateNote(agent, did, diarySpaceUri(did), SETTINGS_RKEY);
    } catch (err) {
      if (isScopeError(err)) return "unauthorized";
      const status = (err as { status?: number })?.status;
      if (status === undefined || status >= 500) {
        console.error("[privateNotes] note grant check failed", errFields(err));
        return "error";
      }
    }

    await writeNoteVisibility(agent, session, "private");
    return "on";
  } catch (err) {
    if (err instanceof SettingsError && err.status === 409) return "whole-diary";
    console.error("[privateNotes] enabling failed; notes stay public", errFields(err));
    return "error";
  }
}

/**
 * Makes friends-only the default for new notes (Settings: Friends). This
 * session must already reach the friends space (src/lib/friendsNotes/access:
 * "ok"; the route sends anything else through /api/auth/upgrade first).
 * In order: the friends space exists, its members are put to the account's
 * current mutuals (in the background), and only then the setting is
 * written. Never throws; anything but "friends" leaves the setting as it was.
 */
export async function enableFriendsNotes(
  agent: Agent,
  session: SettingsSession,
): Promise<EnableResult> {
  const did = agent.did;
  if (!did) return "error";
  try {
    const route = await friendsRouteFor(agent, session);
    if (route?.access !== "ok") return "friends-unavailable";
    await ensureFriendsSpaceFor(agent, did);
    await writeNoteVisibility(agent, session, "friends");
    return "friends";
  } catch (err) {
    if (err instanceof SettingsError && err.status === 409) return "whole-diary";
    console.error("[friendsNotes] enabling failed; setting unchanged", errFields(err));
    return "error";
  }
}
