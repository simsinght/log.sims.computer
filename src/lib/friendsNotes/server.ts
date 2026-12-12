/**
 * Friends-only notes, wired up: the author's member list kept in step with
 * their tvlog mutuals, the metadata index, the owner's own friends-note
 * text, and a viewer's read of their friends' notes. The decisions are in
 * ./core.ts; who may write is ./access.ts.
 *
 * Privacy rules this file keeps:
 *  - The PDS decides who reads: a viewer's notes are fetched with the
 *    VIEWER's own space credential (getDelegationToken on their PDS, then
 *    authorizeSpaceSync on the author's), never with the author's session.
 *    A viewer whose grant lacks the friends space sees none.
 *  - Note text lives in process memory only (minutes), keyed by (viewer,
 *    author); the SQLite index (friend_notes) holds which notes exist and
 *    what they are about, never their text. Logs and metrics carry counts,
 *    durations and error names only.
 *  - Mutuality is checked again at render time from the follow index, so an
 *    unfollow hides an author's notes at once, whatever credential or text
 *    is still cached.
 *  - Every failure degrades to "no friends' notes shown".
 *  - Stranger-chosen hosts (the author's PDS from their DID document) are
 *    reached only through src/lib/net/safeFetch.ts.
 */
import { Agent, AtpAgent } from "@atproto/api";
import { getStore, observeFollowChanges } from "@/lib/appview/service";
import { getSessionOAuthClient } from "@/lib/atproto/oauth";
import { latestPasswordSession, savePasswordSession, forgetPasswordSession } from "@/lib/atproto/passwordTokens";
import { resolveIdentity } from "@/lib/atproto/identity";
import {
  allMemberDids,
  ensureFriendsSpace,
  friendsSpaceUri,
  putReadMembers,
  removeMembers,
} from "@/lib/atproto/spaces";
import { getRecord, listRecords, type WriteDestination } from "@/lib/atproto/write";
import {
  FRIENDS_SPACE_FAILED,
  NOTE_COLLECTION,
  PrivateNoteError,
  type NoteVisibilityChoice,
} from "@/lib/atproto/privateNotes";
import type { NotesRoute } from "@/lib/atproto/routing";
import { SpaceCredentialManager, type SpaceTransport } from "@/lib/atproto/space-credentials";
import { grantedScope } from "@/lib/atproto/listCopy";
import { scopeHasFriendsGrant } from "@/lib/atproto/scopes";
import { didDocInfo } from "@/lib/social/remote";
import { guardedFetch, guardedRequestJson } from "@/lib/net/safeFetch";
import { profilesFor } from "@/lib/friends/server";
import { friendName } from "@/lib/friends/feed";
import { count, addMsSince } from "@/lib/metrics/counters";
import {
  LIMITS,
  createGate,
  createSpaceBudget,
  noteMeta,
  noteTextOf,
  planMembership,
  reconcileDue,
  selectForRender,
} from "./core";
import { LIKE_COLLECTION, toLike } from "@/lib/likes";
import { REPLY_COLLECTION, toReply } from "@/lib/replies";
import { inRoot } from "@/lib/rootContext";
import { singleton } from "@/lib/singleton";
import { errName } from "@/lib/errors";
import { ttlCache, type TtlCache } from "@/lib/ttlCache";

const MINUTE = 60_000;
const NEGATIVE_TTL_MS = 2 * MINUTE;
const ENSURE_TTL_MS = 10 * MINUTE;
const FETCH_TIMEOUT_MS = 5_000;

interface TextEntry {
  texts: Map<string, string>;
  expiresAt: number;
}

interface Globals {
  // Single-flight reconciles, and when each author's last one was tried.
  running: Map<string, Promise<void>>;
  tried: Map<string, number>;
  // Follow changes coalesced for a moment before reconciling.
  timers: Map<string, ReturnType<typeof setTimeout>>;
  // Authors whose friends space is known to exist (without the store too).
  created: Set<string>;
  // When each author's space was last confirmed with the PDS.
  ensured: TtlCache<string, true>;
  // `${viewer} ${author}` -> the author's friends-note text as the viewer may read it.
  texts: Map<string, TextEntry>;
  // Owner's own friends-note text.
  own: Map<string, TextEntry>;
  ownRunning: Map<string, Promise<void>>;
  // rkeys the app wrote while an author's own re-list ran.
  touched: Map<string, Set<string>>;
  budget: ReturnType<typeof createSpaceBudget>;
  gate: ReturnType<typeof createGate>;
}

// The owner's own friends-note text fetched one record at a time (a page of
// /profile/notes), keyed `${did} ${rkey}`: memory only, minutes, like `own`.
const pageTexts = singleton("__tvlogOwnFriendsPageTexts", () =>
  ttlCache<string, string>({ ttlMs: LIMITS.ownTextTtlMs, max: 5000 }),
);

const S: Globals = singleton("__tvlogFriendsNotes", (): Globals => ({
  running: new Map(),
  tried: new Map(),
  timers: new Map(),
  created: new Set(),
  ensured: ttlCache<string, true>({ ttlMs: ENSURE_TTL_MS }),
  texts: new Map(),
  own: new Map(),
  ownRunning: new Map(),
  touched: new Map(),
  budget: createSpaceBudget(),
  gate: createGate(),
}));

S.ensured ??= ttlCache<string, true>({ ttlMs: ENSURE_TTL_MS });

function store() {
  try {
    return getStore();
  } catch {
    return null;
  }
}

function warn(msg: string, err?: unknown): void {
  // Error names/codes only: never a DID, handle, title or note text.
  console.warn(`[friendsNotes] ${msg}`, err === undefined ? "" : { error: errName(err) });
}

/** `p`, or `fallback` once `ms` have passed. Never rejects. */
function within<T>(p: Promise<T>, ms: number, fallback: T, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.catch(() => fallback),
    new Promise<T>((r) => {
      timer = setTimeout(() => {
        onTimeout?.();
        r(fallback);
      }, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

// --- the author's own session, outside a request ---------------------------------

/**
 * An agent for `did` from its stored sign-in (OAuth, else the app-password
 * tokens), for keeping its member list when it isn't the one asking. Null
 * when there is none or it can't be resumed.
 */
async function agentForDid(did: string): Promise<Agent | null> {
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

/** Whether this agent's sign-in may keep the friends space (OAuth: by its grant; app password: the PDS decides). */
async function canKeep(agent: Agent, did: string): Promise<boolean> {
  const scope = await grantedScope(agent);
  if (typeof scope === "string") return scopeHasFriendsGrant(scope, did);
  return true;
}

// --- membership ---------------------------------------------------------------

function markPending(did: string): void {
  try {
    const st = store();
    const cur = st?.friendSpace(did);
    st?.setFriendSpace(did, { pendingSince: cur?.pendingSince ?? Date.now() });
  } catch {
    // the next visit retries anyway
  }
}

/**
 * Brings the author's member list to their current tvlog mutuals (diff
 * against listMembers, ≤ 100 DIDs a call, removals first, within the
 * hourly space-write budget), then re-lists their friends notes for the
 * metadata index. Uses `agent` (the author's request session) or their
 * stored sign-in. Single-flight per author; never throws. Without the
 * appview store there is no follow index, so nothing is done.
 */
export function reconcileFriends(did: string, agent?: Agent | null): Promise<void> {
  const inflight = S.running.get(did);
  if (inflight) return inflight;
  const p = inRoot(async () => {
    const st = store();
    if (!st) return;
    const started = Date.now();
    S.tried.set(did, started);
    const a = agent ?? (await agentForDid(did));
    if (!a || !(await canKeep(a, did))) {
      markPending(did);
      count("friendsNotes.reconcilePending");
      return;
    }
    const space = friendsSpaceUri(did);
    try {
      const desired = st.tvMutualsAll(did, LIMITS.maxMembers);
      const { dids: current } = await allMemberDids(a, space, LIMITS.maxMembers + 100);
      const plan = planMembership(desired, current, S.budget.left(did));
      let members = current.length;
      for (const batch of plan.remove) {
        await removeMembers(a, space, batch);
        S.budget.spend(did, batch.length);
        members -= batch.length;
        count("friendsNotes.membersRemoved", batch.length);
      }
      for (const batch of plan.add) {
        await putReadMembers(a, space, batch);
        S.budget.spend(did, batch.length);
        members += batch.length;
        count("friendsNotes.membersAdded", batch.length);
      }
      st.setFriendSpace(did, {
        members,
        syncedAt: Date.now(),
        pendingSince: plan.deferred > 0 ? (st.friendSpace(did)?.pendingSince ?? Date.now()) : null,
      });
      count("friendsNotes.reconciles");
      await relistOwn(a, did);
    } catch (err) {
      count("friendsNotes.reconcileFailures");
      warn("reconcile failed; pending until the next visit", err);
      markPending(did);
    } finally {
      addMsSince("friendsNotes.reconcileMs", started);
    }
  });
  const tracked = p.catch(() => {}).finally(() => S.running.delete(did));
  S.running.set(did, tracked);
  return tracked;
}

/** Whether the author has a friends space (as far as tvlog knows). */
function hasSpace(did: string): boolean {
  if (S.created.has(did)) return true;
  try {
    return store()?.friendSpace(did)?.createdAt != null;
  } catch {
    return false;
  }
}

/**
 * Before the first friends note: the author's friends space exists, and
 * (in the background) its members are put to their current mutuals.
 * Throws when the space can't be created (the note is then not written).
 */
export async function ensureFriendsSpaceFor(agent: Agent, did: string): Promise<string> {
  const uri = friendsSpaceUri(did);
  // Checked against the PDS at most every ten minutes (a getSpace, or the
  // create), so a space removed elsewhere is made again before the next write.
  if (S.ensured.get(did)) return uri;
  await ensureFriendsSpace(agent, did);
  S.created.add(did);
  S.ensured.set(did, true);
  try {
    store()?.setFriendSpace(did, { createdAt: Date.now() });
  } catch {
    // kept in memory; the store learns on the next write
  }
  // New (or made again): members to the current mutuals. Otherwise a cheap
  // diff that finds nothing to do.
  void reconcileFriends(did, agent);
  return uri;
}

/**
 * Before an edit that may write a friends note (chosen, or the account's
 * default): make sure the friends space exists, so editLog's write lands.
 * Throws PrivateNoteError when it can't be created (nothing is written).
 * Also the author's periodic reconcile, when due.
 */
export async function prepareFriendsEdit(
  agent: Agent,
  did: string,
  notes: NotesRoute,
  visibility: NoteVisibilityChoice | undefined,
): Promise<void> {
  if (notes.friends?.access !== "ok") return;
  friendsActivity(agent, did);
  const wantsFriends = visibility === "friends" || (visibility === undefined && notes.write === "friends");
  if (!wantsFriends) return;
  try {
    await ensureFriendsSpaceFor(agent, did);
  } catch (err) {
    warn("friends space create failed; nothing saved", err);
    throw new PrivateNoteError(FRIENDS_SPACE_FAILED, 503);
  }
}

/**
 * A notes-related request by an author with friends access: reconcile when
 * the last one is over 15 minutes old, or one is pending (their session was
 * unusable when a follow changed) and the last try is a few minutes old.
 * Returns at once.
 */
export function friendsActivity(agent: Agent, did: string): void {
  try {
    if (!hasSpace(did)) return;
    const state = store()?.friendSpace(did);
    const now = Date.now();
    const lastTry = S.tried.get(did) ?? null;
    const due =
      reconcileDue(state?.syncedAt ?? null, now) ||
      (state?.pendingSince != null && reconcileDue(lastTry, now, LIMITS.retryMs));
    if (due && reconcileDue(lastTry, now, LIMITS.retryMs)) void reconcileFriends(did, agent);
  } catch {
    // never in the way of the request
  }
}

/** Server start (instrumentation.ts): follow changes the appview sees reach friendsFollowChanged. */
export function startFriendsNotes(): void {
  observeFollowChanges(friendsFollowChanged);
}

/**
 * A follow record of `did` (subject `subject`) was written or deleted, by
 * this app or seen on the firehose: each side with a friends space
 * reconciles shortly (coalesced), with its stored sign-in.
 */
export function friendsFollowChanged(did: string, subject: string): void {
  for (const who of [did, subject]) {
    if (!who || !hasSpace(who)) continue;
    const t = S.timers.get(who);
    if (t) clearTimeout(t);
    const timer = setTimeout(() => {
      S.timers.delete(who);
      void reconcileFriends(who);
    }, 2_000);
    timer.unref?.();
    S.timers.set(who, timer);
  }
}

// --- metadata index + the owner's own text ------------------------------------

/**
 * Write-through for one friends note the app just wrote (null: deleted):
 * its metadata into the index, its text into the owner's in-memory copy.
 */
export function recordFriendsNoteWrite(did: string, rkey: string, record: Record<string, unknown> | null): void {
  try {
    S.touched.get(did)?.add(rkey);
    const meta = record ? noteMeta(record) : null;
    store()?.setFriendNote(did, rkey, meta);
    const own = S.own.get(did);
    const text = record ? noteTextOf(record) : null;
    if (own) {
      if (text) own.texts.set(rkey, text);
      else own.texts.delete(rkey);
    }
    if (text) pageTexts.set(`${did} ${rkey}`, text);
    else pageTexts.delete(`${did} ${rkey}`);
  } catch (err) {
    warn("index write-through failed", err);
  }
}

/** Re-reads the author's own friends space: metadata into the index, text into memory. */
function relistOwn(agent: Agent, did: string): Promise<void> {
  const inflight = S.ownRunning.get(did);
  if (inflight) return inflight;
  const touched = new Set<string>();
  S.touched.set(did, touched);
  const dest: WriteDestination = { kind: "space", spaceUri: friendsSpaceUri(did) };
  const p = inRoot(async () => {
    const texts = new Map<string, string>();
    const rows: { rkey: string; tmdbId: string; season: number | null; episode: number | null; updatedMs: number }[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < LIMITS.maxPages; page++) {
      const res = await listRecords(agent, dest, { repo: did, collection: NOTE_COLLECTION, limit: 100, cursor });
      for (const r of res.records) {
        const rkey = r.uri.split("/").pop() ?? "";
        const text = noteTextOf(r.value);
        const meta = noteMeta(r.value);
        if (text) texts.set(rkey, text);
        if (meta) rows.push({ rkey, ...meta });
      }
      cursor = res.cursor;
      if (!cursor || res.records.length === 0) break;
    }
    const now = Date.now();
    const prev = S.own.get(did);
    for (const k of touched) {
      const t = prev?.texts.get(k);
      if (t) texts.set(k, t);
      else texts.delete(k);
    }
    S.own.set(did, { texts, expiresAt: now + LIMITS.ownTextTtlMs });
    // This account's own likes of friends-only notes live here too: the
    // index's copy is brought in step (a like made by another client, or an
    // index rebuilt from scratch). No notifications: this is a re-read.
    await relistOwnLikes(agent, did, dest).catch((err) => warn("own friends likes re-list failed", err));
    // ...and its replies on friends-only notes (metadata only; never text).
    await relistOwnReplies(agent, did, dest).catch((err) => warn("own friends replies re-list failed", err));
    // Only notes whose log still exists are offered to friends: a note left
    // behind by a log deleted from a sign-in that couldn't reach the space
    // stays out of the index (and so off every page).
    const st = store();
    if (st) {
      const ready = st.getAccount(did)?.backfillState === "complete";
      st.replaceFriendNotes(did, ready ? rows.filter((r) => st.hasWatch(did, r.rkey)) : rows, touched, now);
    }
  });
  const tracked = p
    .catch((err) => {
      // A space that doesn't exist yet is simply empty.
      if ((err as { error?: string })?.error === "RepoNotFound" || /SpaceNotFound/.test(String((err as { error?: string })?.error))) {
        S.own.set(did, { texts: new Map(), expiresAt: Date.now() + LIMITS.ownTextTtlMs });
        return;
      }
      warn("own friends notes re-list failed", err);
    })
    .finally(() => {
      S.ownRunning.delete(did);
      S.touched.delete(did);
    });
  S.ownRunning.set(did, tracked);
  return tracked;
}

/** The account's likes in its own friends space → the index's friends-visibility rows for it (src/lib/likes.ts). */
async function relistOwnLikes(agent: Agent, did: string, dest: WriteDestination): Promise<void> {
  const st = store();
  if (!st) return;
  const now = Date.now();
  const rows: { author: string; rkey: string; likeRkey: string; createdMs: number }[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < LIMITS.maxPages; page++) {
    const res = await listRecords(agent, dest, { repo: did, collection: LIKE_COLLECTION, limit: 100, cursor });
    for (const r of res.records) {
      const likeRkey = r.uri.split("/").pop() ?? "";
      const like = toLike(likeRkey, r.value, now);
      if (like && like.author !== did) rows.push({ author: like.author, rkey: like.rkey, likeRkey, createdMs: like.createdMs });
    }
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) break;
  }
  st.replaceFriendsLikes(did, rows, now);
}

/** The account's replies in its own friends space → the index's friends-visibility rows for it (src/lib/replies.ts; no text). */
async function relistOwnReplies(agent: Agent, did: string, dest: WriteDestination): Promise<void> {
  const st = store();
  if (!st) return;
  const now = Date.now();
  const rows: { replyRkey: string; author: string; rkey: string; createdMs: number }[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < LIMITS.maxPages; page++) {
    const res = await listRecords(agent, dest, { repo: did, collection: REPLY_COLLECTION, limit: 100, cursor });
    for (const r of res.records) {
      const replyRkey = r.uri.split("/").pop() ?? "";
      const reply = toReply(replyRkey, r.value, now);
      if (reply) rows.push({ replyRkey, author: reply.author, rkey: reply.rkey, createdMs: reply.createdMs });
    }
    cursor = res.cursor;
    if (!cursor || res.records.length === 0) break;
  }
  st.replaceFriendsReplies(did, rows, now);
}

/**
 * The owner's friends-only notes by rkey (text), for laying over their own
 * logs. Held in memory at most ten minutes; re-read (waited for briefly)
 * after that. Empty when there is no friends space or it can't be read.
 */
export async function ownFriendsNotesFor(agent: Agent, did: string): Promise<ReadonlyMap<string, string>> {
  try {
    if (!hasSpace(did)) return new Map();
    const hit = S.own.get(did);
    if (hit && hit.expiresAt > Date.now()) return hit.texts;
    await within(relistOwn(agent, did), LIMITS.renderBudgetMs, undefined);
    const fresh = S.own.get(did);
    return fresh && fresh.expiresAt > Date.now() ? fresh.texts : new Map();
  } catch {
    return new Map();
  }
}

/**
 * The owner's friends-only note text for just these rkeys (one page of
 * /profile/notes, which pages by the metadata index): the in-memory copy
 * when it is fresh, else one getRecord per note not held yet (at most
 * LIMITS.concurrency at once), held in memory minutes. Never written to
 * SQLite. A note that can't be read is simply absent from the answer.
 */
export async function ownFriendsNoteTexts(
  agent: Agent,
  did: string,
  rkeys: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  const out = new Map<string, string>();
  if (rkeys.length === 0) return out;
  const whole = S.own.get(did);
  const fresh = whole && whole.expiresAt > Date.now() ? whole.texts : null;
  const missing: string[] = [];
  for (const k of rkeys) {
    const t = fresh?.get(k) ?? pageTexts.get(`${did} ${k}`);
    if (t !== undefined) out.set(k, t);
    else missing.push(k);
  }
  const dest: WriteDestination = { kind: "space", spaceUri: friendsSpaceUri(did) };
  let next = 0;
  const worker = async () => {
    while (next < missing.length) {
      const rkey = missing[next++];
      try {
        const r = await getRecord(agent, dest, { repo: did, collection: NOTE_COLLECTION, rkey });
        const text = r ? noteTextOf(r.value) : null;
        if (text) out.set(rkey, pageTexts.set(`${did} ${rkey}`, text));
      } catch (err) {
        warn("own friends note read failed", err);
      }
    }
  };
  await within(
    Promise.all(Array.from({ length: Math.min(LIMITS.concurrency, missing.length) }, worker)).then(() => undefined),
    FETCH_TIMEOUT_MS,
    undefined,
  );
  return out;
}

/**
 * The rkeys of the owner's friends-only notes (the metadata index; one
 * re-list of the space first when it was never listed, or without the
 * index, the in-memory copy). Empty without a friends space.
 */
export async function ownFriendsNoteKeys(agent: Agent, did: string): Promise<ReadonlySet<string>> {
  try {
    if (!hasSpace(did)) return new Set();
    const st = store();
    if (st) {
      if (st.friendSpace(did)?.notesListedAt == null) await within(relistOwn(agent, did), LIMITS.renderBudgetMs, undefined);
      return new Set(st.friendNoteKeys(did));
    }
    return new Set((await ownFriendsNotesFor(agent, did)).keys());
  } catch {
    return new Set();
  }
}

/** Whether the owner has friends-only notes as far as the index knows (no network). */
export function ownFriendsNoteCount(did: string): number {
  try {
    return store()?.friendNoteKeys(did).length ?? 0;
  } catch {
    return 0;
  }
}

// --- a viewer reading friends' notes -------------------------------------------

function xrpcError(status: number, json: unknown): Error {
  const body = (json ?? {}) as { error?: unknown };
  return Object.assign(new Error("request failed"), {
    name: "FriendsNotesRead",
    status,
    error: typeof body.error === "string" ? body.error.slice(0, 64) : undefined,
  });
}

// Other people's PDSes: resolved from their DID documents and fetched
// through safeFetch (https only, public addresses, pinned, capped).
const transport: SpaceTransport = {
  async pdsUrlFor(did) {
    return (await didDocInfo(did)).pds.origin;
  },
  async post(service, nsid, body) {
    const r = await inRoot(() =>
      guardedRequestJson(new URL(`/xrpc/${nsid}`, service), { method: "POST", body }, {
        name: "FriendsNotes",
        timeoutMs: FETCH_TIMEOUT_MS,
        maxBytes: 64 * 1024,
      }),
    );
    if (r.status !== 200) throw xrpcError(r.status, r.json);
    return r.json;
  },
  async get(service, nsid, params, headers) {
    const url = new URL(`/xrpc/${nsid}`, service);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const r = await inRoot(() =>
      guardedRequestJson(url, { headers }, { name: "FriendsNotes", timeoutMs: FETCH_TIMEOUT_MS, maxBytes: 1024 * 1024 }),
    );
    if (r.status !== 200) throw xrpcError(r.status, r.json);
    return r.json;
  },
};

function textKey(viewer: string, author: string): string {
  return `${viewer} ${author}`;
}

function cachedText(viewer: string, author: string): TextEntry | null {
  const e = S.texts.get(textKey(viewer, author));
  if (!e) return null;
  if (e.expiresAt <= Date.now()) {
    S.texts.delete(textKey(viewer, author));
    return null;
  }
  return e;
}

function pruneTexts(): void {
  const now = Date.now();
  for (const [k, e] of S.texts) if (e.expiresAt <= now) S.texts.delete(k);
  for (const [k, e] of S.own) if (e.expiresAt <= now) S.own.delete(k);
}

/**
 * Every record of `collection` in `author`'s friends space as `viewer` may
 * read it: the viewer's own credential (minted and cached as for notes),
 * through the same guarded transport and the server-wide fetch gate. Up to
 * `maxPages` pages of 100. Throws when the space can't be read (not a
 * member, no space, the PDS down). Friends lists use this
 * (src/lib/friendsLists.ts).
 */
export async function readFriendsSpaceAs(
  viewerAgent: Agent,
  viewer: string,
  author: string,
  collection: string,
  maxPages: number,
): Promise<{ rkey: string; value: Record<string, unknown> }[]> {
  return S.gate.run(async () => {
    const space = friendsSpaceUri(author);
    const mgr = await SpaceCredentialManager.create(viewerAgent, viewer, transport);
    if (!mgr.hasCredential(space)) count("friendsNotes.credentialMints");
    const out: { rkey: string; value: Record<string, unknown> }[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const res = await mgr.listRecords(space, author, { collection, limit: 100, cursor });
      for (const r of res.records) out.push({ rkey: r.uri.split("/").pop() ?? "", value: r.value });
      cursor = res.cursor;
      if (!cursor || res.records.length === 0) break;
    }
    return out;
  });
}

/** When `viewer`'s cached credential for `author`'s friends space stops being used, or null. */
export async function friendsCredentialExpiry(viewerAgent: Agent, viewer: string, author: string): Promise<number | null> {
  const mgr = await SpaceCredentialManager.create(viewerAgent, viewer, transport);
  return mgr.credentialExpiresAt(friendsSpaceUri(author));
}

/** The author's friends-note text as `viewer` may read it, fetched with the viewer's credential. */
async function fetchAuthor(viewerAgent: Agent, viewer: string, author: string): Promise<void> {
  const started = Date.now();
  const space = friendsSpaceUri(author);
  try {
    const mgr = await SpaceCredentialManager.create(viewerAgent, viewer, transport);
    if (!mgr.hasCredential(space)) count("friendsNotes.credentialMints");
    const texts = new Map<string, string>();
    let cursor: string | undefined;
    for (let page = 0; page < LIMITS.maxPages; page++) {
      const res = await mgr.listRecords(space, author, { collection: NOTE_COLLECTION, limit: 100, cursor });
      for (const r of res.records) {
        const text = noteTextOf(r.value);
        if (text) texts.set(r.uri.split("/").pop() ?? "", text);
      }
      cursor = res.cursor;
      if (!cursor || res.records.length === 0) break;
    }
    const credExp = mgr.credentialExpiresAt(space) ?? Date.now() + LIMITS.textTtlMs;
    S.texts.set(textKey(viewer, author), {
      texts,
      expiresAt: Math.min(Date.now() + LIMITS.textTtlMs, credExp),
    });
    count("friendsNotes.fetches");
  } catch (err) {
    // Not a member (yet), no space, a PDS down: nothing from this author
    // for a couple of minutes.
    count("friendsNotes.fetchFailures");
    warn("friend's notes unreadable", err);
    S.texts.set(textKey(viewer, author), { texts: new Map(), expiresAt: Date.now() + NEGATIVE_TTL_MS });
  } finally {
    addMsSince("friendsNotes.fetchMs", started);
  }
}

export function accountHandle(st: NonNullable<ReturnType<typeof store>>, did: string): string | null {
  try {
    const h = st.getAccount(did)?.handle;
    return h && h !== did ? h : null;
  } catch {
    return null;
  }
}

export interface FriendNoteItem {
  did: string;
  rkey: string;
  season: number | null;
  episode: number | null;
  text: string;
  updatedMs: number;
  name: string;
  handle: string | null;
  avatar: string | null;
}

export interface FriendNotesResult {
  items: FriendNoteItem[];
  more: boolean;
  /** Friends have notes here, but this sign-in can't read them (offer the sign-in, quietly). */
  needsGrant: boolean;
}

const EMPTY: FriendNotesResult = { items: [], more: false, needsGrant: false };

/**
 * Friends' notes on a show (or one season, or one episode) for `viewer`:
 * newest first, at most LIMITS.perPage, only from current mutuals, fetched
 * with the viewer's own credential. `access` is the viewer's FriendsRoute
 * access. Done within the render budget; never rejects.
 */
export async function friendNotesForPage(opts: {
  agent: Agent;
  viewer: string;
  access: "ok" | "reauth" | "unavailable" | undefined;
  where: { tmdbId: number; season?: number; episode?: number };
  guest?: () => Promise<boolean>;
  budgetMs?: number;
  // More rows than a page section shows (the full notes page).
  perPage?: number;
}): Promise<FriendNotesResult> {
  const started = Date.now();
  count("friendsNotes.renders");
  const work = (async (): Promise<FriendNotesResult> => {
    const st = store();
    if (!st) return EMPTY;
    pruneTexts();
    const rows = st.friendNotesForViewer(
      opts.viewer,
      { tmdbId: String(opts.where.tmdbId), season: opts.where.season, episode: opts.where.episode },
      Math.max(LIMITS.candidates, (opts.perPage ?? 0) * 2),
    );
    if (rows.length === 0) return EMPTY;
    if (opts.access !== "ok") return { ...EMPTY, needsGrant: opts.access === "reauth" };
    const isMutual = (did: string) => st.tvMutual(opts.viewer, did);
    const pick = selectForRender(rows, {
      viewer: opts.viewer,
      isMutual,
      cached: (did) => cachedText(opts.viewer, did) !== null,
      ...(opts.perPage ? { perPage: opts.perPage } : {}),
    });
    // Names and avatars in parallel with the fetches (cached Bluesky profiles).
    const authors = [...new Set(pick.rows.map((r) => r.did))];
    const profilesP = within(profilesFor(authors, 800), 900, new Map());
    const fetchable: string[] = [];
    for (const did of pick.fetch) {
      if (opts.guest && !(await opts.guest())) {
        count("friendsNotes.skippedAuthors");
        continue;
      }
      fetchable.push(did);
    }
    await Promise.all(
      fetchable.map((did) => S.gate.run(() => fetchAuthor(opts.agent, opts.viewer, did))),
    );
    const profiles = await profilesP;
    const items: FriendNoteItem[] = [];
    for (const r of pick.rows) {
      // Again, now: an unfollow while the fetch ran hides it too.
      if (!isMutual(r.did)) continue;
      // Only while its log exists (when the author's index is complete).
      if (st.getAccount(r.did)?.backfillState === "complete" && !st.hasWatch(r.did, r.rkey)) continue;
      const text = cachedText(opts.viewer, r.did)?.texts.get(r.rkey);
      if (!text) continue;
      const p = profiles.get(r.did) ?? null;
      // No Bluesky profile (an account only on its own PDS): the handle it
      // signed in to tvlog with.
      const handle = p?.handle ?? accountHandle(st, r.did);
      items.push({
        did: r.did,
        rkey: r.rkey,
        season: r.season,
        episode: r.episode,
        text,
        updatedMs: r.updatedMs,
        name: friendName(p) ?? handle ?? "Friend",
        handle,
        avatar: p?.avatar ?? null,
      });
    }
    count("friendsNotes.shown", items.length);
    return { items, more: pick.more, needsGrant: false };
  })();
  try {
    return await within(work, opts.budgetMs ?? LIMITS.renderBudgetMs, EMPTY, () =>
      count("friendsNotes.renderTimeouts"),
    );
  } finally {
    addMsSince("friendsNotes.renderMs", started);
  }
}

/**
 * Friends-only notes on these logs (friends notes share their log's rkey)
 * for `viewer` (/activity): only by current mutuals (the query, and again
 * after the fetch), read with the viewer's own credential, at most
 * LIMITS.fetchAuthorsPerRender authors fetched per call (the rest from the
 * in-memory cache, or left out), within the render budget. `did/rkey` →
 * text. Never rejects; nothing on failure.
 */
export async function friendNoteTextsFor(opts: {
  agent: Agent;
  viewer: string;
  access: "ok" | "reauth" | "unavailable" | undefined;
  keys: { did: string; rkey: string }[];
  budgetMs?: number;
}): Promise<Map<string, string>> {
  const none = new Map<string, string>();
  if (opts.access !== "ok" || opts.keys.length === 0) return none;
  const work = (async (): Promise<Map<string, string>> => {
    const st = store();
    if (!st) return none;
    pruneTexts();
    const rows = st.friendNotesForLogs(opts.viewer, opts.keys);
    if (rows.length === 0) return none;
    const isMutual = (did: string) => st.tvMutual(opts.viewer, did);
    const pick = selectForRender(rows, {
      viewer: opts.viewer,
      isMutual,
      cached: (did) => cachedText(opts.viewer, did) !== null,
      perPage: rows.length,
    });
    await Promise.all(pick.fetch.map((did) => S.gate.run(() => fetchAuthor(opts.agent, opts.viewer, did))));
    const out = new Map<string, string>();
    for (const r of pick.rows) {
      if (!isMutual(r.did)) continue;
      const text = cachedText(opts.viewer, r.did)?.texts.get(r.rkey);
      if (text) out.set(`${r.did}/${r.rkey}`, text);
    }
    count("friendsNotes.shown", out.size);
    return out;
  })();
  return within(work, opts.budgetMs ?? LIMITS.renderBudgetMs, none, () => count("friendsNotes.renderTimeouts"));
}

/**
 * Whether `viewer` can read `author`'s friends-only note at `rkey` right now:
 * a current mutual, the index knows the note, and the viewer's own
 * credential read it (the in-memory copy, or one fresh read). What a like
 * on it requires (src/lib/likes/server.ts): nobody likes a friends-only note
 * they couldn't read. Never throws.
 */
export async function friendNoteReadable(viewerAgent: Agent, viewer: string, author: string, rkey: string): Promise<boolean> {
  return (await friendNoteText(viewerAgent, viewer, author, rkey)) !== null;
}

/**
 * `author`'s friends-only note at `rkey` as `viewer` may read it (the rules
 * of friendNoteReadable), or null. The text is held in memory only (the
 * same per-viewer cache as the notes sections). Never throws.
 */
export async function friendNoteText(viewerAgent: Agent, viewer: string, author: string, rkey: string): Promise<string | null> {
  try {
    const st = store();
    if (!st || viewer === author || !st.tvMutual(viewer, author) || !st.hasFriendsNote(author, rkey)) return null;
    let hit = cachedText(viewer, author);
    if (!hit || !hit.texts.has(rkey)) {
      await S.gate.run(() => fetchAuthor(viewerAgent, viewer, author));
      hit = cachedText(viewer, author);
    }
    const text = hit?.texts.get(rkey);
    return text && st.tvMutual(viewer, author) ? text : null;
  } catch {
    return null;
  }
}

/** /api/healthz: counts only. */
export function friendsNotesHealth(): { spaces: number; pending: number; notes: number; textEntries: number } | null {
  try {
    const st = store();
    const c = st ? st.friendSpaceCounts() : { spaces: S.created.size, pending: 0, notes: 0 };
    return { ...c, textEntries: S.texts.size + S.own.size };
  } catch (err) {
    warn("health failed", err);
    return null;
  }
}
