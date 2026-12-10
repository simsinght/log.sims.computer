/**
 * Space lifecycle + membership for accounts on an allowlisted spaces host. This slice owns the
 * *existence* of a user's spaces and who can access them — not the watch data
 * inside them (that routes through the write seam in ./write.ts). All calls
 * here are self-ops against the user's own PDS with the normal session
 * (com.atproto.space.* lifecycle, com.atproto.memberspace.* membership), so the
 * delegation-token -> space-credential dance for cross-member reads lives in
 * ./space-credentials, not here.
 *
 * Discovery is deterministic: each account has at most one diary space and one
 * shared watchlist space, at fixed (type, skey) conventions, so "does it exist"
 * is a getSpace by URI rather than a listSpaces scan.
 */
import type { Agent } from "@atproto/api";
import {
  formatSpaceUri,
  normalizeSpaceUri,
  parseSpaceUri,
} from "@/lib/atproto/space-uri";
import { resolveIdentity } from "@/lib/atproto/identity";
import type { AppSession } from "@/lib/session";
import { spacesExpectedFor } from "@/lib/atproto/spaces-hosts";
import { singleton } from "@/lib/singleton";
import { errFields } from "@/lib/errors";

// The unauthenticated "does this PDS support spaces" check (Settings).
export {
  classifySpacesProbe,
  spacesSupportFor,
  type SpacesSupport,
} from "@/lib/atproto/spaces-support";

// A space's `type` is an NSID describing its modality; `skey` differentiates
// multiple spaces of the same type under one owner. tvlog fixes both so the
// same account always resolves to the same space URIs across logins.
interface SpaceDef {
  type: string;
  skey: string;
}

export const DIARY_SPACE: SpaceDef = {
  type: "at.stim.tv.diary",
  skey: "diary",
};
export const WATCHLIST_SPACE: SpaceDef = {
  type: "at.stim.tv.watchlist",
  skey: "watchlist",
};
// Friends-only notes (src/lib/friendsNotes): one per author, members = the
// author's tvlog mutuals, read-only. Never listed in Settings' spaces section.
export const FRIENDS_SPACE: SpaceDef = {
  type: "at.stim.tv.friends",
  skey: "friends",
};

// Member-list policy with every flag at its default (no public read/write, no
// published policy/members) and no `allowedApps`, i.e. any app may read for a
// member — the 29 Oct equivalent of the old memberListPolicy + open appAccess.
const MEMBER_LIST_POLICY = {
  $type: "com.atproto.memberspace.policy",
} as const;

export type SpaceKind = "diary" | "watchlist";

export interface SpaceMember {
  did: string;
  handle: string | null;
  // The member's grants as the PDS reports them (listMembers).
  read: boolean;
  write: boolean;
}

export interface AppSpace {
  kind: SpaceKind;
  uri: string;
  ownerDid: string;
  // Diary is single-writer (owner only); watchlist is multi-writer (any
  // member writes into their own space-repo). Members are readers in both.
  multiWriter: boolean;
  members: SpaceMember[];
}

// --- error classification -----------------------------------------------------
// The SDK surfaces XRPCError with `.status` + `.error`; we match on those
// rather than instanceof so behaviour is stable across SDK versions.

interface Xrpcish {
  status?: number;
  error?: string;
  message?: string;
}

function errText(err: unknown): { status?: number; text: string } {
  const e = err as Xrpcish;
  return {
    status: e?.status,
    text: `${e?.error ?? ""} ${e?.message ?? ""}`.toLowerCase(),
  };
}

function isMethodUnsupported(err: unknown): boolean {
  const { status, text } = errText(err);
  if (status === 404 || status === 501) return true;
  // The reference PDS proxies an XRPC method it doesn't implement and, with no
  // proxy target, answers 400 InvalidRequest "No service configured for <nsid>".
  // That is a definitive "this host has no such method" (e.g. a PDS on an older
  // or newer spaces API than this build).
  // InvalidSpaceUri ("Not a space uri") is the same mismatch the other way
  // round: a PDS still on the alpha can't parse the beta's `at:space/` URIs
  // (and a beta PDS can't parse the alpha's), so this build can't use it.
  return /no service configured for|methodnotimplemented|not implemented|xrpcnotsupported|not supported|unsupported|invalidspaceuri|not a space uri/.test(
    text,
  );
}

// A scope/permission rejection means the PDS knows the method and is enforcing
// its scope — i.e. it *does* support spaces, this token just isn't authorized
// for them (a transition:generic token on a spaces PDS). Distinguished from
// method-unsupported so the UI can prompt a re-login rather than hiding spaces.
export function isScopeError(err: unknown): boolean {
  const { status, text } = errText(err);
  if (status === 403) return true;
  // "Bad token scope" (400 InvalidToken) is what the spaces PDS answers a
  // legacy session whose scope isn't access-full: every space/memberspace
  // route requires ACCESS_FULL in the beta, so an app-password session always
  // gets this (a full createSession session or an OAuth token is needed).
  return /scopemissing|missing required scope|insufficient_?scope|invalid_scope|not permitted for this scope|bad token scope/.test(
    text,
  );
}

// A space the caller can't see (non-member) reports RepoNotFound, not Forbidden,
// so both "does not exist" and "no access" collapse to the same signal.
function isSpaceMissing(err: unknown): boolean {
  const { status, text } = errText(err);
  if (status === 404) return true;
  return /spacenotfound|reponotfound|not found|does not exist|could not locate/.test(
    text,
  );
}

function isSpaceAlreadyExists(err: unknown): boolean {
  return /spacealreadyexists|already exists/.test(errText(err).text);
}

// --- capability detection -----------------------------------------------------

export interface CapabilityResult {
  capable: boolean;
  // Whether the answer is trustworthy enough to cache. A clear "not
  // implemented", a scope rejection, or a clean success is definitive; a
  // network/auth blip is not, so we retry rather than cache a false negative.
  definitive: boolean;
  // Set when the PDS supports spaces but this token isn't authorized for them
  // (a scope rejection). `capable` is still true — the account can reach spaces
  // once it re-authorizes through the spaces OAuth client.
  unauthorized?: boolean;
  // Set on any error-derived not-capable result (definitive OR non-definitive) —
  // the probe error, so callers can log/surface why the account read as not
  // capable. Absent on a clean success and on the capable-but-unauthorized case.
  error?: unknown;
}

// Text-only "space not found" matcher for the capability probe. Deliberately
// has NO status-404 shortcut (unlike isSpaceMissing): getSpace on a non-spaces
// PDS returns 404 for the *unknown method* — which method-unsupported must claim
// first — and the live sandbox returns 400 + error 'SpaceNotFound' for a
// genuinely missing space, so status tells us nothing here; only the text does.
function isSpaceNotFoundText(err: unknown): boolean {
  return /spacenotfound|reponotfound/.test(errText(err).text);
}

// Probe capability via getSpace on the account's OWN diary space. getSpace
// asserts the exact (type, authority, skey) tuple our diary grant covers,
// whereas listSpaces asserts a wildcard skey the skey-specific grant can't
// satisfy (a correctly-scoped token would read as unauthorized). Resolves to one
// of four definitive states plus an indefinite one:
//   - success (space exists)  -> capable
//   - scope/403 error         -> capable, but unauthorized (token lacks scope)
//   - method-unsupported       -> not capable (e.g. bsky.social)
//   - space-not-found (text)   -> capable (PDS understood; space not ensured yet)
//   - anything else            -> unknown (network/auth blip); don't cache, retry
export async function detectSpacesCapability(
  agent: Agent,
  ownerDid: string,
): Promise<CapabilityResult> {
  try {
    await agent.com.atproto.space.getSpace({
      space: diarySpaceUri(ownerDid),
    });
    return { capable: true, definitive: true };
  } catch (err) {
    // Order is load-bearing:
    // 1. A scope rejection means the PDS enforces space scope -> capable, but
    //    this token isn't authorized for it.
    if (isScopeError(err))
      return { capable: true, definitive: true, unauthorized: true };
    // 2. Method-unsupported MUST precede the space-not-found check: a non-spaces
    //    PDS answers 404 for the unknown getSpace method, which a status-based
    //    "space missing" test would misread as capable-but-empty.
    if (isMethodUnsupported(err))
      return { capable: false, definitive: true, error: err };
    // 3. The PDS understood the request; the diary space just doesn't exist yet
    //    (normal before the first ensure). Text-only match — see above.
    if (isSpaceNotFoundText(err)) return { capable: true, definitive: true };
    // 4. Unknown failure (network/auth blip): don't cache, retry later.
    return { capable: false, definitive: false, error: err };
  }
}

// --- space lifecycle ----------------------------------------------------------

function spaceUriFor(ownerDid: string, def: SpaceDef): string {
  return formatSpaceUri({ authority: ownerDid, type: def.type, skey: def.skey });
}

async function spaceExists(agent: Agent, spaceUri: string): Promise<boolean> {
  try {
    await agent.com.atproto.space.getSpace({ space: spaceUri });
    return true;
  } catch (err) {
    if (isSpaceMissing(err)) return false;
    throw err;
  }
}

async function ensureSpace(
  agent: Agent,
  ownerDid: string,
  def: SpaceDef,
): Promise<string> {
  const uri = spaceUriFor(ownerDid, def);
  if (await spaceExists(agent, uri)) return uri;
  try {
    const res = await agent.com.atproto.space.createSpace({
      spaceType: def.type,
      skey: def.skey,
      policy: MEMBER_LIST_POLICY,
    });
    return res.data.space;
  } catch (err) {
    // Lost a race with a concurrent ensure — the space now exists, which is
    // exactly the state we wanted.
    if (isSpaceAlreadyExists(err)) return uri;
    throw err;
  }
}

export function ensureDiarySpace(
  agent: Agent,
  ownerDid: string,
): Promise<string> {
  return ensureSpace(agent, ownerDid, DIARY_SPACE);
}

export function createWatchlistSpace(
  agent: Agent,
  ownerDid: string,
): Promise<string> {
  return ensureSpace(agent, ownerDid, WATCHLIST_SPACE);
}

// Deterministic space URIs — the routing layer (./routing.ts) needs these
// without paying for a getSpace round trip on the hot path.
export function diarySpaceUri(ownerDid: string): string {
  return spaceUriFor(ownerDid, DIARY_SPACE);
}
export function watchlistSpaceUri(ownerDid: string): string {
  return spaceUriFor(ownerDid, WATCHLIST_SPACE);
}
export function friendsSpaceUri(ownerDid: string): string {
  return spaceUriFor(ownerDid, FRIENDS_SPACE);
}

/** Ensures the author's friends space exists (member-list policy, no members yet). */
export function ensureFriendsSpace(agent: Agent, ownerDid: string): Promise<string> {
  return ensureSpace(agent, ownerDid, FRIENDS_SPACE);
}

export type FriendsProbe = "exists" | "missing" | "noGrant" | "unsupported" | "unknown";

/**
 * The authenticated check for friends-only notes on this session: getSpace
 * on the account's own friends space. "exists"/"missing": the PDS knows
 * spaces and this token reaches the friends space type; "noGrant": a scope
 * rejection (an older grant, a default-client token, an app password on a
 * PDS that refuses them); "unsupported": no spaces here; "unknown": a blip.
 */
export async function probeFriendsSpace(agent: Agent, ownerDid: string): Promise<FriendsProbe> {
  try {
    await agent.com.atproto.space.getSpace({ space: friendsSpaceUri(ownerDid) });
    return "exists";
  } catch (err) {
    if (isScopeError(err)) return "noGrant";
    if (isMethodUnsupported(err)) return "unsupported";
    if (isSpaceNotFoundText(err)) return "missing";
    return "unknown";
  }
}

/** Does the author's friends space exist? (A scope error throws.) */
export function friendsSpaceExists(agent: Agent, ownerDid: string): Promise<boolean> {
  return spaceExists(agent, friendsSpaceUri(ownerDid));
}

/**
 * Every member DID of an owned space, up to `max` (listMembers, 100 a page).
 * `complete` is false when there were more.
 */
export async function allMemberDids(
  agent: Agent,
  spaceUri: string,
  max = 5000,
): Promise<{ dids: string[]; complete: boolean }> {
  const dids: string[] = [];
  let cursor: string | undefined;
  do {
    const res = await agent.com.atproto.memberspace.listMembers({
      space: normalizeSpaceUri(spaceUri),
      cursor,
      limit: 100,
    });
    for (const m of res.data.members) dids.push(m.did);
    cursor = res.data.cursor;
    if (res.data.members.length === 0) cursor = undefined;
  } while (cursor && dids.length < max);
  return { dids, complete: !cursor };
}

/** Adds read-only members (≤ 100 per call, the PDS's limit). */
export async function putReadMembers(agent: Agent, spaceUri: string, dids: string[]): Promise<void> {
  if (dids.length === 0) return;
  if (dids.length > 100) throw new Error("putMembers takes at most 100 DIDs");
  await agent.com.atproto.memberspace.putMembers({
    space: normalizeSpaceUri(spaceUri),
    members: dids.map((did) => ({ did, read: true, write: false })),
  });
}

/** Removes members (≤ 100 per call). */
export async function removeMembers(agent: Agent, spaceUri: string, dids: string[]): Promise<void> {
  if (dids.length === 0) return;
  if (dids.length > 100) throw new Error("removeMembers takes at most 100 DIDs");
  await agent.com.atproto.memberspace.removeMembers({
    space: normalizeSpaceUri(spaceUri),
    dids,
  });
}

// Does this owner have a shared watchlist space yet? Gates whether watchlist
// reads/writes route to the space or stay on the public repo.
export function watchlistSpaceExists(
  agent: Agent,
  ownerDid: string,
): Promise<boolean> {
  return spaceExists(agent, watchlistSpaceUri(ownerDid));
}

// Just the member DIDs (no handle resolution) — the cross-member read path
// needs the list of writer repos to sweep, cheaply.
export async function spaceMemberDids(
  agent: Agent,
  spaceUri: string,
): Promise<string[]> {
  const dids: string[] = [];
  let cursor: string | undefined;
  do {
    const res = await agent.com.atproto.memberspace.listMembers({
      space: spaceUri,
      cursor,
      limit: 100,
    });
    for (const m of res.data.members) dids.push(m.did);
    cursor = res.data.cursor;
  } while (cursor && dids.length < 500);
  return dids;
}

async function listMembersResolved(
  agent: Agent,
  spaceUri: string,
): Promise<SpaceMember[]> {
  const members: SpaceMember[] = [];
  let cursor: string | undefined;
  do {
    const res = await agent.com.atproto.memberspace.listMembers({
      space: spaceUri,
      cursor,
      limit: 100,
    });
    for (const m of res.data.members) {
      members.push({ did: m.did, handle: null, read: m.read, write: m.write });
    }
    cursor = res.data.cursor;
  } while (cursor && members.length < 500);

  // Handles are a display nicety — a member with no resolvable handle (common
  // for spike accounts before their DNS record lands) still shows by DID.
  await Promise.all(
    members.map(async (m) => {
      try {
        m.handle = (await resolveIdentity(m.did)).handle;
      } catch {
        m.handle = null;
      }
    }),
  );
  return members;
}

/**
 * The user's app-managed spaces: the diary (ensured to exist) and the shared
 * watchlist (only if the user has created it). Each carries its resolved member
 * list.
 */
export async function getAppSpaces(
  agent: Agent,
  ownerDid: string,
): Promise<AppSpace[]> {
  const spaces: AppSpace[] = [];

  const diaryUri = await ensureDiarySpace(agent, ownerDid);
  spaces.push({
    kind: "diary",
    uri: diaryUri,
    ownerDid,
    multiWriter: false,
    members: await listMembersResolved(agent, diaryUri),
  });

  const watchlistUri = spaceUriFor(ownerDid, WATCHLIST_SPACE);
  if (await spaceExists(agent, watchlistUri)) {
    spaces.push({
      kind: "watchlist",
      uri: watchlistUri,
      ownerDid,
      multiWriter: true,
      members: await listMembersResolved(agent, watchlistUri),
    });
  }

  return spaces;
}

// --- membership ---------------------------------------------------------------

// Resolve a member reference to a DID. A `did:` prefix is taken as-is; anything
// else is a handle resolved against the *user's* PDS (via the session agent),
// not a global resolver — spike handles resolve there before their public DNS
// record exists.
async function resolveMemberDid(
  agent: Agent,
  identifier: string,
): Promise<string> {
  const value = identifier.trim().replace(/^@/, "");
  if (!value) throw new Error("Enter a handle or DID.");
  if (value.startsWith("did:")) return value;
  try {
    const res = await agent.com.atproto.identity.resolveHandle({
      handle: value.toLowerCase(),
    });
    if (res.data.did) return res.data.did;
  } catch {
    // fall through to the shared error below
  }
  throw new Error(
    `Couldn't resolve "${identifier}". If the handle isn't set up yet, add the member by DID (did:plc:… or did:web:…).`,
  );
}

// Members always read. Write follows the space's modality: the diary is
// single-writer (members only read the owner's repo), the shared watchlist is
// multi-writer (each member writes into their own space-repo). `write: false`
// also keeps a diary member out of the writer set.
function memberWriteFor(spaceUri: string): boolean {
  try {
    return parseSpaceUri(spaceUri).type === WATCHLIST_SPACE.type;
  } catch {
    return false;
  }
}

export async function addSpaceMember(
  agent: Agent,
  spaceUri: string,
  identifier: string,
): Promise<{ did: string }> {
  const did = await resolveMemberDid(agent, identifier);
  await agent.com.atproto.memberspace.putMembers({
    // The URI comes from the client: re-emit it in the beta form.
    space: normalizeSpaceUri(spaceUri),
    members: [{ did, read: true, write: memberWriteFor(spaceUri) }],
  });
  return { did };
}

export async function removeSpaceMember(
  agent: Agent,
  spaceUri: string,
  did: string,
): Promise<void> {
  await agent.com.atproto.memberspace.removeMembers({
    space: normalizeSpaceUri(spaceUri),
    dids: [did],
  });
}

/** True when the space URI is owned by the given DID — mutation guard. */
export function isOwnedBy(spaceUri: string, ownerDid: string): boolean {
  try {
    return parseSpaceUri(spaceUri).authority === ownerDid;
  } catch {
    return false;
  }
}

/**
 * Told about every sign-in (initSpacesForSession): the appview
 * (src/lib/appview/service.ts noteSignIn) registers itself here when it
 * loads, at server start, so this module doesn't import it. Never throws.
 */
const signInObserver = singleton<{ fn?: (did: string | undefined) => void }>("__tvlogSignInObserver", () => ({}));

export function observeSignIn(fn: (did: string | undefined) => void): void {
  signInObserver.fn = fn;
}

/**
 * Best-effort sign-in hook. Probes and caches spaces capability on the
 * session for an account that uses its diary space — the whole diary there
 * (diary mode "space"), private notes, or a token from the spaces client
 * (which can read notes kept private before the setting was turned off) —
 * and ensures the diary space exists for the first two. Any other account
 * (bsky.social included) is cached not-capable without a probe: since the
 * spaces public beta its PDS may well implement spaces, but nothing of its
 * diary is in one. Never throws — capability probing must not be able to
 * break sign-in. Expects session.diaryMode to be resolved already.
 */
export async function initSpacesForSession(
  agent: Agent,
  session: AppSession,
): Promise<void> {
  const did = agent.did;
  // Both sign-in paths come through here: tell the appview (never throws).
  signInObserver.fn?.(did);
  const usesSpace =
    spacesExpectedFor(session) || session.diaryMode?.noteVisibility === "private";
  if (!usesSpace && session.oauthClient !== "spaces") {
    session.spacesCapable = false;
    session.spacesUnauthorized = false;
    return;
  }
  // The probe targets the account's own diary space URI, so it needs the DID.
  if (!did) return;
  try {
    const { capable, definitive, unauthorized, error } =
      await detectSpacesCapability(agent, did);
    if (definitive) {
      session.spacesCapable = capable;
      session.spacesUnauthorized = unauthorized ?? false;
      console.info(
        `[spaces] capability: ${capable}${unauthorized ? " (unauthorized)" : ""} (definitive)`,
        { did },
      );
    } else {
      console.error("[spaces] capability probe failed", {
        did,
        ...errFields(error),
      });
    }
    // Only ensure the diary space when the token can actually reach spaces. An
    // unauthorized (scope-missing) token would just 403 here.
    if (capable && !unauthorized && usesSpace) {
      try {
        await ensureDiarySpace(agent, did);
      } catch (err) {
        // Diary is re-ensured lazily on first /api/spaces load; a transient
        // failure here shouldn't block sign-in.
        console.error("[spaces] ensureDiarySpace failed", {
          did,
          ...errFields(err),
        });
      }
    }
  } catch (err) {
    // never break sign-in
    console.error("[spaces] initSpacesForSession failed", {
      did,
      ...errFields(err),
    });
  }
}
