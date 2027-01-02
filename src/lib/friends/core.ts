/**
 * The home's Activity row (and the suggested people at its start): the network
 * log index (the last month of public at.stim.tv.log records of TRACKED
 * accounts, kept lean), the Bluesky follow lists of viewers who asked for
 * suggestions, the cached profiles, and the queries that turn them into
 * rows. The network calls, the clock and the
 * store are injected, so scripts/friends-check.ts drives it with fakes; the
 * app's wiring (the Jetstream socket, real fetchers, the flag) is ./server.ts.
 *
 * Light by construction (the server's compute is offered to every user):
 *  - only tracked accounts have rows (networkStore.ts TRACKED: followed on tvlog
 *    by some viewer here); any other account
 *    on the feed costs one `network_accounts` row (that it exists) and
 *    nothing else. When a viewer follows it later, a lazy catch-up covers it;
 *  - a catch-up is ONE page of an account's newest 20 records (only those
 *    inside the 30-day window are kept), run one at a time with a pause,
 *    only for followed accounts;
 *  - relay discovery (at most daily) only learns which accounts exist;
 *  - a viewer's Bluesky follow list is read ONLY when they turned Bluesky
 *    suggestions on (store.bskySuggest = "on"), when they ask (Check) and
 *    then when they load the home or Find friends and the cached one is over
 *    6 h old: one request chain at a time across the server, capped in
 *    pages; dropped after 30 days without a visit, deleted when they stop;
 *  - profiles are fetched only for accounts about to appear in a row or in
 *    a people list, and for the members directory (every known tvlog
 *    account: signed in here, or seen with tvlog records), 25 per request,
 *    one request at a time, kept 24 h;
 *  - a member's tvlog display name comes from the index when it reads their
 *    settings record (signed in here), else from ONE getRecord of
 *    at.stim.tv.settings/self on their PDS (through safeFetch, via the
 *    injected fetchSettings), one at a time, at most tvNameBatch per
 *    housekeeping round, kept 24 h;
 *  - no timer: housekeeping (prune, discovery, retries, the directory's
 *    refresh) runs at most hourly, piggybacked on stream events and home
 *    renders (and a Members search may start the directory's refresh).
 * Nothing here runs during a page render except the one local query.
 *
 * Who the Activity row shows (THE decision, here and nowhere else): the
 * viewer's follows on tvlog (at.stim.tv.follow records in the appview index,
 * kept in step in the `follows` table by syncTvlogFollows), nothing else.
 * Bluesky follows never put anyone in it: they only feed the suggestion tiles
 * (suggestions), and only for a viewer who asked. A tvlog-followed account
 * is always tracked: it gets a network_accounts row and its catch-up,
 * whether or not relay discovery has seen it.
 *
 * Privacy: logs, counters and health carry counts and durations only, never
 * a DID, handle, title or record contents.
 *
 * Relative imports only (with .ts), for Node's strip-types.
 */
import type { Store } from "../appview/store.ts";
import type { JetEvent } from "../appview/jetstream.ts";
import { addMsSince, count, msStart } from "../metrics/counters.ts";
import { cleanDisplayName } from "../displayName.ts";
import { FOLLOW_COLLECTION, didFromFollowRkey, toFollow } from "../follows.ts";
import { LIKE_COLLECTION, toLike } from "../likes.ts";
import { REPLY_COLLECTION, toReply } from "../replies.ts";
import { notifyFollow, notifyLike, notifyReply, retractFollow, retractLike, retractReply } from "../notifications/record.ts";
import {
  EVENT_COLLECTION_NSIDS,
  collapseEvents,
  createBurstGate,
  deriveNetworkEvent,
  dropBursts,
  type EventItem,
  type NetworkEvent,
  COLLAPSE_SPAN_MS,
  FRIENDS_MAX,
  NETWORK_COLLECTION,
  PER_ACCOUNT_CAP,
  RETENTION_MS,
  collapseFriendsItems,
  deriveNetworkLog,
  deriveProfile,
  friendName,
  isPlausibleDid,
  isPlausibleRkey,
  type FriendProfile,
  type FriendsItem,
} from "./feed.ts";
import { handleAsName } from "../displayName.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const LIMITS = {
  /** Newest records read (one page, never more) when a followed account is caught up. */
  catchupRecords: 20,
  /** Pause after each catch-up (the queue runs one at a time). */
  catchupPauseMs: 2_000,
  /** A failed catch-up is retried after this, at most catchupMaxAttempts times. */
  catchupRetryMs: 30 * MINUTE,
  catchupMaxAttempts: 5,
  /** Relay discovery of accounts that already have the collection: at most this often. */
  discoverEveryMs: 24 * HOUR,
  /** ...and at most this many accounts from it. */
  discoverMaxAccounts: 5_000,
  /** A viewer's Bluesky follow list (opted in only) is re-read after this (in the background). */
  followsTtlMs: 6 * HOUR,
  /** A failed follow-list read is retried after this (the old list stays). */
  followsRetryMs: 15 * MINUTE,
  /** getFollows pages (100 each): 50 pages = 5,000 follows. */
  followsMaxPages: 50,
  /** Follow lists of viewers not seen for this long are dropped. */
  followsKeepMs: 30 * 24 * HOUR,
  /** Profiles are re-read after this. */
  profileTtlMs: 24 * HOUR,
  profileBatch: 25,
  profilePauseMs: 1_000,
  /** Profile-queue length ceiling (excess is dropped; asked again on a later render). */
  profileQueueMax: 500,
  /** Candidate logs read per row (collapsing needs more than ten). */
  candidates: 300,
  /** ...read further (×4) only while a run may continue past them, up to this. */
  candidatesMax: 4_800,
  /** The cursor is persisted at most this often (a restart replays the difference). */
  cursorSaveEveryMs: 5_000,
  /** Housekeeping (prune, discovery check, catch-up retries) at most this often. */
  housekeepEveryMs: HOUR,
  /** A viewer's tvlog follows taken into the row's follow set, at most. */
  tvFollowsMax: 5_000,
  /** /activity: logs read per query (the whole 30-day window, collapsed, then paged). */
  activityCandidates: 4_800,
  /** Suggestions: candidates considered per query (followers + Bluesky follows on tvlog). */
  suggestCandidates: 200,
  /** ...and shown at most (round tiles at the start of the home row). */
  suggestMax: 5,
  /** A suggestion tile is shown for at most this long after it first rendered for a viewer. */
  suggestTtlMs: 7 * 24 * HOUR,
  /** "Just joined": first known on tvlog (signed in here, or first seen with tvlog records) this recently. */
  justJoinedMs: 14 * 24 * HOUR,
  /** Members' settings records read per directory refresh (one at a time). */
  tvNameBatch: 100,
  tvNamePauseMs: 1_000,
  /** A member's tvlog name (read from their record) is re-read after this. */
  tvNameTtlMs: 24 * HOUR,
  /** A Members search refreshes the directory at most this often. */
  directoryKickEveryMs: 5 * MINUTE,
};

export interface FollowsPage {
  dids: string[];
  cursor?: string;
}

export interface FriendsDeps {
  store: Store;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** The account's newest at.stim.tv.log records from its PDS (newest first). Throws on failure. */
  listRecentLogs: (did: string, limit: number) => Promise<{ records: { rkey: string; value: unknown }[]; complete: boolean }>;
  /** The account's newest records of another collection (favorites, list items), newest first. Throws on failure. */
  listRecent?: (did: string, collection: string, limit: number) => Promise<{ records: { rkey: string; value: unknown }[] }>;
  /** One page of the relay's accounts with at.stim.tv.log records. Throws on failure / when unsupported. */
  listReposByCollection?: (cursor: string | undefined) => Promise<{ dids: string[]; cursor?: string }>;
  /** One page of `viewer`'s public Bluesky follows (called only for an opted-in viewer). Throws on failure. */
  fetchFollowsPage: (viewer: string, cursor: string | undefined) => Promise<FollowsPage>;
  /** app.bsky.actor.getProfiles for ≤ 25 DIDs: the raw profile objects. Throws on failure. */
  fetchProfiles: (dids: string[]) => Promise<unknown[]>;
  /** The account's at.stim.tv.settings/self value from its PDS, null when it has none. Throws on failure. */
  fetchSettings?: (did: string) => Promise<Record<string, unknown> | null>;
  log?: (level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) => void;
  limits?: Partial<typeof LIMITS>;
}

/** A suggested person (a round "just joined" tile in the home row): who they are, never what they watch. */
export interface Suggestion {
  did: string;
  name: string;
  handle: string | null;
  avatar: string | null;
  /** They follow the viewer on tvlog. */
  followsYou: boolean;
  /** When they joined tvlog as far as this server knows (newest first). */
  joinedAt: number | null;
  /** Joined within justJoinedMs (the tile says "Just joined", else "On tvlog"). */
  justJoined: boolean;
}

/** An /activity item: a (collapsed) log, or a (collapsed) favorite / Watchlist add. */
export type ActivityCoreItem = ({ kind: "log" } & FriendsItem) | EventItem;

export interface RowItem extends FriendsItem {
  name: string;
  handle: string | null;
  avatar: string | null;
}

const CURSOR_KEY = "network.cursor_us";
const DISCOVERED_KEY = "network.discovered_at";

function errCode(err: unknown): string {
  const e = err as { name?: string; code?: string; status?: number };
  return [e?.name, e?.code, e?.status].filter((x) => x !== undefined && x !== "").join(":") || "unknown";
}

export function createFriends(deps: FriendsDeps) {
  const L = { ...LIMITS, ...deps.limits };
  const store = deps.store;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.()));
  const log =
    deps.log ??
    ((level: "info" | "warn" | "error", msg: string, fields?: Record<string, unknown>) =>
      console[level](`[friends] ${msg}`, fields ?? ""));
  let stopped = false;

  // --- the network feed ---------------------------------------------------------

  let cursorUs: number | null = null;
  let cursorSavedAt = 0;
  let cursorDirty = false;
  let lastMessageAt: number | null = null;

  function loadCursor(): number | null {
    if (cursorUs !== null) return cursorUs;
    const v = store.getState(CURSOR_KEY);
    const n = v ? Number(v) : NaN;
    cursorUs = Number.isFinite(n) && n > 0 ? n : null;
    return cursorUs;
  }

  function flushCursor(): void {
    if (!cursorDirty || cursorUs === null) return;
    try {
      store.setState(CURSOR_KEY, String(cursorUs));
      cursorDirty = false;
      cursorSavedAt = now();
    } catch (err) {
      log("warn", "network cursor save failed", { error: errCode(err) });
    }
  }

  function saveCursor(t: number, force = false): void {
    if (cursorUs !== null && t <= cursorUs) return;
    cursorUs = t;
    cursorDirty = true;
    if (force || now() - cursorSavedAt >= L.cursorSaveEveryMs) flushCursor();
  }

  /**
   * A follow on the network feed (at.stim.tv.follow, any account): stored
   * as a follow edge (store.networkFollowApply) only for an account the index
   * doesn't hold and only when the follower or the subject is a tvlog
   * member, so follower counts include people who never signed in here.
   * Same hostile-input rules as logs: DIDs and the record checked
   * (toFollow: the key IS the subject), nothing else kept.
   */
  function onFollowEvent(c: Extract<JetEvent, { kind: "commit" }>["commit"]): void {
    if (!isPlausibleDid(c.did) || typeof c.rkey !== "string" || c.rkey.length > 300) {
      count("network.invalid");
      return;
    }
    try {
      if (c.operation === "delete") {
        const applied = store.networkFollowApply(c.did, c.rkey, null, 0);
        count(applied ? "network.applied" : "network.ignored");
        const subject = applied ? didFromFollowRkey(c.rkey) : null;
        if (subject) retractFollow(store, c.did, subject, now());
        return;
      }
      const f = toFollow(c.rkey, c.record);
      if (!f) {
        count("network.invalid");
        return;
      }
      if (f.subject === c.did) {
        count("network.ignored");
        return;
      }
      const had = store.tvFollows(c.did, f.subject);
      const applied = store.networkFollowApply(c.did, c.rkey, f.subject, f.createdMs);
      count(applied ? "network.applied" : "network.ignored");
      // A new edge notifies its subject (when they are signed in here).
      if (applied && !had) notifyFollow(store, c.did, f.subject, now());
    } catch (err) {
      count("network.handlerErrors");
      log("warn", "network follow apply failed", { error: errCode(err) });
    }
  }

  /**
   * A like on the network feed (at.stim.tv.like, any account; public
   * repos only, so a PUBLIC like). Hostile input: the liker's DID, the key
   * and the record are checked (toLike: the subject is a log at-uri, the
   * key IS the subject's), self-likes dropped. Kept only when the liker or
   * the note's author is a tvlog member, at most NETWORK_LIKES_PER_LIKER
   * per liker not signed in here; when the author is signed in here and
   * their index is complete, only on a log of theirs that has a public
   * note. A new one notifies the author; a delete removes it and retracts
   * that. Likes in friends spaces never reach a socket (write-through only).
   */
  function onLikeEvent(c: Extract<JetEvent, { kind: "commit" }>["commit"]): void {
    if (!isPlausibleDid(c.did) || !isPlausibleRkey(c.rkey)) {
      count("likes.networkInvalid");
      return;
    }
    try {
      if (c.operation === "delete") {
        const gone = store.likeDeleteByKey(c.did, c.rkey);
        if (gone) {
          count("likes.network");
          retractLike(store, c.did, gone.author, gone.rkey, now());
        } else count("likes.networkIgnored");
        return;
      }
      const seen = Math.floor(c.timeUs / 1000);
      const like = toLike(c.rkey, c.record, seen);
      if (!like) {
        count("likes.networkInvalid");
        return;
      }
      if (like.author === c.did || !(store.isMember(c.did) || store.isMember(like.author))) {
        count("likes.networkIgnored");
        return;
      }
      const author = store.getAccount(like.author);
      if (author?.backfillState === "complete" && author.routing === "public" && !store.hasPublicNote(like.author, like.rkey)) {
        count("likes.networkIgnored");
        return;
      }
      const r = store.likeUpsert({
        liker: c.did,
        author: like.author,
        rkey: like.rkey,
        visibility: "public",
        likeRkey: c.rkey,
        createdMs: like.createdMs,
        now: now(),
        capped: store.getAccount(c.did) === null,
      });
      count(r === "refused" ? "likes.networkIgnored" : "likes.network");
      if (r === "inserted") notifyLike(store, c.did, like.author, like.rkey, now());
    } catch (err) {
      count("network.handlerErrors");
      log("warn", "network like apply failed", { error: errCode(err) });
    }
  }

  /**
   * A reply on the network feed (at.stim.tv.reply, any account; public
   * repos only, so a PUBLIC reply). Hostile input: the replier's DID and the
   * key are checked, the record too (toReply: a TID key, the subject a log
   * at-uri, text cleaned of control characters and within the limits).
   * Kept only when the replier or the note's author is a tvlog member; when
   * the author is signed in here and their index is complete, only on a log
   * of theirs that has a public note; at most REPLY_LIMITS.perNote per note
   * and networkPerReplier per replier not signed in here. Its text is kept
   * (a public record; bounded). A new one notifies the author (the hourly
   * per-actor cap applies); a delete removes it (and, when it was their last
   * there, retracts that); an edit elsewhere updates the text. Replies in
   * friends spaces never reach a socket.
   */
  function onReplyEvent(c: Extract<JetEvent, { kind: "commit" }>["commit"]): void {
    if (!isPlausibleDid(c.did) || !isPlausibleRkey(c.rkey)) {
      count("replies.networkInvalid");
      return;
    }
    try {
      if (c.operation === "delete") {
        const gone = store.replyDelete(c.did, "public", c.rkey);
        if (gone) {
          count("replies.network");
          retractReply(store, c.did, gone.author, gone.rkey, now());
        } else count("replies.networkIgnored");
        return;
      }
      const seen = Math.floor(c.timeUs / 1000);
      const reply = toReply(c.rkey, c.record, seen);
      if (!reply) {
        // An edit that made it invalid takes it out.
        if (c.operation === "update") store.replyDelete(c.did, "public", c.rkey);
        count("replies.networkInvalid");
        return;
      }
      if (!(store.isMember(c.did) || store.isMember(reply.author))) {
        count("replies.networkIgnored");
        return;
      }
      const author = store.getAccount(reply.author);
      if (author?.backfillState === "complete" && author.routing === "public" && !store.hasPublicNote(reply.author, reply.rkey)) {
        count("replies.networkIgnored");
        return;
      }
      const r = store.replyUpsert({
        replier: c.did,
        visibility: "public",
        replyRkey: c.rkey,
        author: reply.author,
        rkey: reply.rkey,
        text: reply.text,
        createdMs: reply.createdMs,
        now: now(),
        capped: store.getAccount(c.did) === null,
      });
      count(r === "refused" ? "replies.networkIgnored" : "replies.network");
      if (r === "inserted") notifyReply(store, c.did, reply.author, reply.rkey, c.rkey, now());
    } catch (err) {
      count("network.handlerErrors");
      log("warn", "network reply apply failed", { error: errCode(err) });
    }
  }

  const bursts = createBurstGate();

  /**
   * A favorite or list item on the network feed (only tracked accounts'
   * are kept): a create of a recent favorite / public Watchlist add is
   * stored unless the account is sending a burst of them (an import or bulk
   * action: dropped, with the ones that got in during the window); an
   * update keeps an existing event in step (a list item moved off the
   * Watchlist drops it; moving onto it is not an "add"); a delete removes
   * it. Identifiers and dates only.
   */
  function onEventRecord(c: Extract<JetEvent, { kind: "commit" }>["commit"]): void {
    if (!isPlausibleDid(c.did) || !isPlausibleRkey(c.rkey)) {
      count("network.invalid");
      return;
    }
    try {
      if (!store.isFollowed(c.did)) {
        count("network.ignored");
        return;
      }
      if (c.operation === "delete") {
        count(store.networkEventDelete(c.did, c.collection, c.rkey) ? "network.applied" : "network.ignored");
        return;
      }
      const seen = Math.floor(c.timeUs / 1000);
      const v = deriveNetworkEvent(c.collection, c.rkey, c.record, seen);
      if (!v.ok) {
        const removed = store.networkEventDelete(c.did, c.collection, c.rkey);
        count(v.reason === "invalid" ? "network.invalid" : removed ? "network.applied" : "network.ignored");
        return;
      }
      if (c.operation === "update") {
        if (!store.networkEventHas(c.did, c.collection, c.rkey)) {
          count("network.ignored");
          return;
        }
        store.networkEventUpsert(c.did, c.collection, v.row, now());
        count("network.applied");
        return;
      }
      const b = bursts.note(c.did, v.row.kind, seen, `${c.collection} ${c.rkey}`);
      if (b.burst) {
        // The first time: the ones that got in during the window go too.
        if (b.first) {
          for (const ref of b.earlier) {
            const [collection, rkey] = ref.split(" ");
            store.networkEventDelete(c.did, collection, rkey);
          }
        }
        count("network.ignored");
        return;
      }
      store.networkEventUpsert(c.did, c.collection, v.row, now());
      count("network.applied");
    } catch (err) {
      count("network.handlerErrors");
      log("warn", "network event apply failed", { error: errCode(err) });
    }
  }

  /** One Jetstream event from the collection-only socket. Never throws. */
  function onEvent(e: JetEvent): void {
    lastMessageAt = now();
    if (e.kind === "commit" && e.commit.collection === FOLLOW_COLLECTION) {
      onFollowEvent(e.commit);
      return;
    }
    if (e.kind === "commit" && e.commit.collection === LIKE_COLLECTION) {
      onLikeEvent(e.commit);
      return;
    }
    if (e.kind === "commit" && e.commit.collection === REPLY_COLLECTION) {
      onReplyEvent(e.commit);
      return;
    }
    if (e.kind === "commit" && EVENT_COLLECTION_NSIDS.includes(e.commit.collection)) {
      onEventRecord(e.commit);
      return;
    }
    if (e.kind !== "commit" || e.commit.collection !== NETWORK_COLLECTION) {
      count("network.ignored");
      return;
    }
    const c = e.commit;
    if (!isPlausibleDid(c.did) || !isPlausibleRkey(c.rkey)) {
      count("network.invalid");
      return;
    }
    try {
      if (c.operation === "delete") {
        count(store.networkDelete(c.did, c.rkey) ? "network.applied" : "network.ignored");
        // The log is gone: so are its note's likes and replies (and their notifications).
        store.likesDeleteSubject(c.did, c.rkey);
        store.repliesDeleteSubject(c.did, c.rkey);
        return;
      }
      const v = deriveNetworkLog(c.rkey, c.record, Math.floor(c.timeUs / 1000));
      store.networkAccountSeen(c.did, now());
      // Only tracked accounts are stored; the rest are just known.
      if (!store.isFollowed(c.did)) {
        count(v.ok || v.reason !== "invalid" ? "network.ignored" : "network.invalid");
        housekeepSoon();
        return;
      }
      // Followed, but never caught up (followed before it was known): do it now.
      if (store.queueCatchup(c.did)) kickCatchups();
      if (!v.ok) {
        // An update can turn a kept log into one the row wouldn't show.
        const removed = store.networkDelete(c.did, c.rkey);
        count(v.reason === "invalid" ? "network.invalid" : removed ? "network.applied" : "network.ignored");
        return;
      }
      const r = store.networkUpsert(c.did, v.row, now(), PER_ACCOUNT_CAP);
      count(r === "unchanged" ? "network.ignored" : "network.applied");
    } catch (err) {
      count("network.handlerErrors");
      log("warn", "network apply failed", { error: errCode(err) });
    }
  }

  /**
   * The stream couldn't resume (no cursor, or older than Jetstream's replay
   * window): take it from now, and let the known accounts' catch-ups cover
   * the gap (queued, rate-limited like any other).
   */
  function onGap(openedUs: number): void {
    count("network.gaps");
    saveCursor(openedUs, true);
    try {
      const n = store.requeueNetworkCatchups() + store.queueAllFollowedCatchups();
      log("info", "network feed started from now; catching up known accounts", { accounts: n });
    } catch (err) {
      log("warn", "requeue after gap failed", { error: errCode(err) });
    }
    kickCatchups();
  }

  // --- accounts and catch-ups -----------------------------------------------------

  let housekeptAt = 0;

  /** Prune, discovery and catch-up retries, at most once per housekeepEveryMs. No timer. */
  function housekeepSoon(): void {
    const t = now();
    if (stopped || t - housekeptAt < L.housekeepEveryMs) return;
    housekeptAt = t;
    // After the caller (a socket message, a page's Activity row) is done,
    // and the prune a statement at a time with a yield between: the first
    // run after a start reads cold pages (production: one 125 ms
    // transaction in the message handler that triggered it).
    flushCursor();
    // Its queries are small, and the row being drawn joins the profile batch it starts.
    refreshDirectory();
    housekeeping = new Promise<void>((resolve) =>
      setImmediate(() => {
        if (stopped) return resolve();
        void pruneInSteps()
          .then(() => {
            if (stopped) return;
            void discover();
            void kickCatchups();
          })
          .finally(() => {
            housekeeping = null;
            resolve();
          });
      }),
    );
  }
  let housekeeping: Promise<void> | null = null;

  let catchupLoop: Promise<void> | null = null;

  /** Starts the catch-up queue if it isn't running. */
  function kickCatchups(): Promise<void> {
    if (catchupLoop || stopped) return catchupLoop ?? Promise.resolve();
    catchupLoop = (async () => {
      // Yield first, so `catchupLoop` is set before the body can finish.
      await null;
      try {
        for (;;) {
          if (stopped) return;
          const due = store.networkCatchupsDue(now(), L.catchupRetryMs, L.catchupMaxAttempts, 1);
          if (due.length === 0) return;
          await catchUp(due[0]);
          await sleep(L.catchupPauseMs);
        }
      } catch (err) {
        log("warn", "catch-up queue stopped", { error: errCode(err) });
      } finally {
        catchupLoop = null;
      }
    })();
    return catchupLoop;
  }

  async function catchUp(did: string): Promise<boolean> {
    count("friends.catchups");
    const started = msStart();
    try {
      const read = await deps.listRecentLogs(did, L.catchupRecords);
      const seenAt = now();
      const rows = [];
      const seen: string[] = [];
      for (const r of read.records.slice(0, L.catchupRecords)) {
        if (!isPlausibleRkey(r.rkey)) continue;
        seen.push(r.rkey);
        const v = deriveNetworkLog(r.rkey, r.value, seenAt);
        if (v.ok) rows.push(v.row);
      }
      store.networkCatchUp(did, rows, seen, read.complete, seenAt, PER_ACCOUNT_CAP);
      // Favorites and Watchlist adds: one page each, recent and not a burst.
      if (deps.listRecent) {
        for (const collection of EVENT_COLLECTION_NSIDS) {
          const page = await deps.listRecent(did, collection, L.catchupRecords);
          const evs: NetworkEvent[] = [];
          for (const r of page.records.slice(0, L.catchupRecords)) {
            const v = deriveNetworkEvent(collection, r.rkey, r.value, seenAt);
            if (v.ok) evs.push(v.row);
          }
          store.networkEventsReplace(did, collection, dropBursts(evs), seenAt);
        }
      }
      store.markNetworkCatchup(did, true, seenAt);
      // It has tvlog records (old ones count): a member of the directory.
      if (seen.length > 0) store.networkAccountSeen(did, seenAt, true);
      count("friends.catchupRecords", seen.length);
      return true;
    } catch (err) {
      count("friends.catchupFailures");
      log("warn", "catch-up failed", { error: errCode(err) });
      try {
        store.markNetworkCatchup(did, false, now());
      } catch {
        // the store itself failing: the next tick tries again
      }
      return false;
    } finally {
      addMsSince("friends.catchupMs", started);
    }
  }

  let discovering = false;

  /**
   * Learns from the relay which accounts already have the collection (they
   * logged before this server listened), at most once per discoverEveryMs.
   * Only the ones some viewer here follows are caught up (queued); the rest
   * stay idle until someone follows them.
   */
  async function discover(force = false): Promise<number> {
    if (!deps.listReposByCollection || discovering || stopped) return 0;
    const last = Number(store.getState(DISCOVERED_KEY) ?? 0);
    if (!force && now() - last < L.discoverEveryMs) return 0;
    discovering = true;
    let added = 0;
    try {
      let cursor: string | undefined;
      let seen = 0;
      do {
        const page = await deps.listReposByCollection(cursor);
        for (const d of page.dids) {
          if (seen >= L.discoverMaxAccounts) break;
          if (!isPlausibleDid(d)) continue;
          seen++;
          if (store.networkAccountSeen(d, now())) added++;
        }
        cursor = page.cursor || undefined;
      } while (cursor && seen < L.discoverMaxAccounts && !stopped);
      store.setState(DISCOVERED_KEY, String(now()));
      count("friends.discoveries");
      const queued = store.queueAllFollowedCatchups();
      log("info", "relay discovery done", { accounts: seen, added, queued });
      if (queued) void kickCatchups();
    } catch (err) {
      count("friends.discoveryFailures");
      // Retry no sooner than an hour (unsupported relays keep failing).
      store.setState(DISCOVERED_KEY, String(now() - L.discoverEveryMs + HOUR));
      log("warn", "relay discovery failed; relying on first-seen catch-ups", { error: errCode(err) });
    } finally {
      discovering = false;
    }
    return added;
  }

  /** Retention: old rows, rows past each account's cap, forgotten viewers' follow lists, orphan profiles. */
  /** Retention at once, in one transaction (the checks; housekeeping uses pruneInSteps). */
  function prune(): void {
    try {
      const t = now();
      const rows = store.pruneNetwork(t - RETENTION_MS, PER_ACCOUNT_CAP);
      const caches = store.pruneFriendsCaches(t - L.followsKeepMs, t - 7 * L.profileTtlMs);
      if (rows || caches.followLists || caches.profiles) {
        log("info", "pruned", { rows, followLists: caches.followLists, profiles: caches.profiles });
      }
    } catch (err) {
      log("warn", "prune failed", { error: errCode(err) });
    }
  }

  /** The same retention, a statement per transaction with a yield between. */
  async function pruneInSteps(): Promise<void> {
    try {
      const t = now();
      let rows = 0;
      for (const step of store.pruneNetworkSteps(t - RETENTION_MS, PER_ACCOUNT_CAP)) {
        rows += step();
        await new Promise<void>((r) => setImmediate(r));
      }
      const caches = store.pruneFriendsCaches(t - L.followsKeepMs, t - 7 * L.profileTtlMs);
      if (rows || caches.followLists || caches.profiles) {
        log("info", "pruned", { rows, followLists: caches.followLists, profiles: caches.profiles });
      }
    } catch (err) {
      log("warn", "prune failed", { error: errCode(err) });
    }
  }

  // --- follows ----------------------------------------------------------------------

  const followsInflight = new Map<string, Promise<boolean>>();
  const followsFailedAt = new Map<string, number>();
  // One follow-list read at a time across the server.
  let followsChain: Promise<unknown> = Promise.resolve();

  /**
   * Re-reads `viewer`'s Bluesky follows (joins one in flight), only while
   * they have Bluesky suggestions on: otherwise nothing is fetched. Never
   * throws; false keeps the old list.
   */
  function refreshFollows(viewer: string): Promise<boolean> {
    const inflight = followsInflight.get(viewer);
    if (inflight) return inflight;
    if (store.bskySuggest(viewer) !== "on") return Promise.resolve(false);
    const run = followsChain.then(async (): Promise<boolean> => {
      // Turned off while waiting its turn: nothing to read.
      if (store.bskySuggest(viewer) !== "on") return false;
      count("friends.followsFetches");
      try {
        const dids = new Set<string>();
        let cursor: string | undefined;
        let pages = 0;
        do {
          const page = await deps.fetchFollowsPage(viewer, cursor);
          for (const d of page.dids) if (isPlausibleDid(d) && d !== viewer) dids.add(d);
          cursor = page.cursor || undefined;
          pages++;
        } while (cursor && pages < L.followsMaxPages);
        // Written only if still on (store.replaceFollows checks, in its transaction).
        if (!store.replaceFollows(viewer, [...dids], !!cursor, now())) return false;
        followsFailedAt.delete(viewer);
        return true;
      } catch (err) {
        count("friends.followsFailures");
        followsFailedAt.set(viewer, now());
        log("warn", "follow list read failed; keeping the cached one", { error: errCode(err) });
        return false;
      }
    });
    followsChain = run.catch(() => undefined);
    const tracked = run.finally(() => followsInflight.delete(viewer));
    followsInflight.set(viewer, tracked);
    return tracked;
  }

  // viewer → the store's change generation for them when last synced.
  const tvSynced = new Map<string, number>();

  /**
   * Puts the viewer's tvlog follows (the index's at.stim.tv.follow rows)
   * into the row's follow set, exactly (see the header). Cheap
   * when nothing changed (the account's write generation is unchanged).
   * Newly followed accounts are made known and caught up. Returns how many
   * follow rows changed. Never throws.
   */
  function syncTvlogFollows(viewer: string, force = false): number {
    try {
      const gen = store.changeGeneration(viewer);
      if (!force && tvSynced.get(viewer) === gen) return 0;
      const dids = store
        .tvFollowing(viewer, L.tvFollowsMax)
        .map((f) => f.did)
        .filter((d) => d !== viewer && isPlausibleDid(d));
      const changed = store.setTvlogRowFollows(viewer, dids);
      tvSynced.set(viewer, gen);
      if (changed) {
        const t = now();
        // Tracked (caught up), but a member only once seen with records.
        for (const d of dids) store.networkAccountSeen(d, t, false);
        if (store.queueFollowedCatchups(viewer)) void kickCatchups();
      }
      return changed;
    } catch (err) {
      log("warn", "tvlog follows sync failed", { error: errCode(err) });
      return 0;
    }
  }

  /**
   * The viewer's cached Bluesky list state; kicks a background refresh when
   * due. "off": they haven't turned Bluesky suggestions on (nothing fetched).
   */
  function followsState(viewer: string): "fresh" | "stale" | "none" | "off" {
    if (store.bskySuggest(viewer) !== "on") return "off";
    const meta = store.followList(viewer);
    const t = now();
    const failed = followsFailedAt.get(viewer);
    const mayRetry = failed === undefined || t - failed >= L.followsRetryMs;
    if (!meta) {
      if (mayRetry) void refreshFollows(viewer);
      return "none";
    }
    if (t - meta.fetchedAt >= L.followsTtlMs) {
      if (mayRetry) void refreshFollows(viewer);
      return "stale";
    }
    return "fresh";
  }

  // --- profiles ---------------------------------------------------------------------

  const profileQueue = new Set<string>();
  let profileLoop: Promise<void> | null = null;

  function wantProfiles(dids: string[]): void {
    for (const d of dids) {
      if (profileQueue.size >= L.profileQueueMax) break;
      profileQueue.add(d);
    }
    if (!profileLoop && profileQueue.size && !stopped) {
      profileLoop = (async () => {
        await null;
        try {
          while (profileQueue.size && !stopped) {
            const batch = [...profileQueue].slice(0, L.profileBatch);
            for (const d of batch) profileQueue.delete(d);
            // Skip what another pass already refreshed.
            const have = store.networkProfiles(batch);
            const due = batch.filter((d) => {
              const p = have.get(d);
              return !p || now() - p.fetchedAt >= L.profileTtlMs;
            });
            if (due.length === 0) continue;
            count("friends.profileFetches");
            try {
              const raw = await deps.fetchProfiles(due);
              const got: FriendProfile[] = [];
              for (const r of raw) {
                const p = deriveProfile(r);
                if (p && due.includes(p.did)) got.push(p);
              }
              const missing = due.filter((d) => !got.some((p) => p.did === d));
              store.upsertNetworkProfiles(got, missing, now());
            } catch (err) {
              count("friends.profileFailures");
              log("warn", "profile read failed", { error: errCode(err) });
            }
            await sleep(L.profilePauseMs);
          }
        } catch (err) {
          log("warn", "profile queue stopped", { error: errCode(err) });
        } finally {
          profileLoop = null;
        }
      })();
    }
  }

  // --- the members directory --------------------------------------------------------

  const tvNameQueue = new Set<string>();
  let tvNameLoop: Promise<void> | null = null;

  /** Reads members' tvlog names from their settings records, one at a time. */
  function wantTvNames(dids: string[]): void {
    if (!deps.fetchSettings) return;
    for (const d of dids) {
      if (tvNameQueue.size >= L.profileQueueMax) break;
      if (isPlausibleDid(d)) tvNameQueue.add(d);
    }
    if (tvNameLoop || !tvNameQueue.size || stopped) return;
    const fetchSettings = deps.fetchSettings;
    tvNameLoop = (async () => {
      await null;
      try {
        while (tvNameQueue.size && !stopped) {
          const did = tvNameQueue.values().next().value as string;
          tvNameQueue.delete(did);
          count("members.nameReads");
          try {
            const value = await fetchSettings(did);
            store.setFetchedTvName(did, value ? cleanDisplayName(value.displayName) : null, now());
          } catch (err) {
            count("members.nameReadFailures");
            log("warn", "settings read failed", { error: errCode(err) });
            try {
              store.markTvNameChecked(did, now());
            } catch {
              // the store failing: tried again next round
            }
          }
          await sleep(L.tvNamePauseMs);
        }
      } catch (err) {
        log("warn", "settings queue stopped", { error: errCode(err) });
      } finally {
        tvNameLoop = null;
      }
    })();
  }

  let directoryKickedAt = -Infinity;

  /**
   * Queues what the directory lacks: members' Bluesky profiles that are
   * missing or over a day old (the profile queue: 25 per request, one at a
   * time) and tvlog names to read from records (at most tvNameBatch).
   * Never throws.
   */
  function refreshDirectory(): void {
    try {
      directoryKickedAt = now();
      const t = now();
      const due = store.directoryProfilesDue(t - L.profileTtlMs, L.profileQueueMax);
      if (due.length) wantProfiles(due);
      const names = store.directoryTvNamesDue(t - L.tvNameTtlMs, L.tvNameBatch);
      if (names.length) wantTvNames(names);
    } catch (err) {
      log("warn", "directory refresh failed", { error: errCode(err) });
    }
  }

  /**
   * Before a Members search: refresh the directory (at most every
   * directoryKickEveryMs), and when some member has no profile at all yet,
   * wait up to `waitMs` for the profile queue. Never rejects.
   */
  async function directoryWithin(waitMs: number): Promise<void> {
    try {
      if (now() - directoryKickedAt < L.directoryKickEveryMs) return;
      refreshDirectory();
      if (profileLoop && store.directoryMissingCount() > 0) await racing(profileLoop, waitMs, undefined);
    } catch (err) {
      log("warn", "directory wait failed", { error: errCode(err) });
    }
  }

  // --- the row ----------------------------------------------------------------------

  /**
   * The viewer's Activity row from what is cached, right now: one local
   * query, no network. Items whose author has no cached profile yet are left
   * out (and the profile fetched in the background); stale profiles are
   * shown and refreshed. [] when they follow nobody on tvlog.
   */
  function rowFor(viewer: string): RowItem[] {
    return rowWithMissing(viewer).items;
  }

  function rowWithMissing(viewer: string): { items: RowItem[]; missing: number } {
    const started = msStart();
    count("friends.queries");
    housekeepSoon();
    try {
      syncTvlogFollows(viewer);
      if (!store.hasRowFollows(viewer)) return { items: [], missing: 0 };
      const t = now();
      // Collapse with some headroom: items without a profile are dropped after.
      const want = FRIENDS_MAX * 2;
      let limit = L.candidates;
      let logs = store.friendsCandidates(viewer, t - RETENTION_MS, limit);
      let items = collapseFriendsItems(logs, want);
      // A run can continue past the last candidate read (it would undercount
      // its episodes): read further while the candidates ran out at the
      // limit and the oldest item, or a missing one, is within a collapse
      // span of where they stopped. Bounded by candidatesMax.
      while (
        logs.length === limit &&
        limit < L.candidatesMax &&
        (items.length < want || items[items.length - 1].createdMs - logs[logs.length - 1].createdMs <= COLLAPSE_SPAN_MS)
      ) {
        limit = Math.min(limit * 4, L.candidatesMax);
        logs = store.friendsCandidates(viewer, t - RETENTION_MS, limit);
        items = collapseFriendsItems(logs, want);
      }
      if (logs.length === 0) return { items: [], missing: 0 };
      const dids = [...new Set(items.map((i) => i.did))];
      const profiles = store.networkProfiles(dids);
      const due = dids.filter((d) => {
        const p = profiles.get(d);
        return !p || t - p.fetchedAt >= L.profileTtlMs;
      });
      if (due.length) wantProfiles(due);
      const out: RowItem[] = [];
      let missing = 0;
      for (const it of items) {
        const p = profiles.get(it.did);
        const name = friendName(p);
        if (!name) {
          if (!p) missing++;
          continue;
        }
        out.push({ ...it, name, handle: p?.handle ?? null, avatar: p?.avatar ?? null });
        if (out.length >= FRIENDS_MAX) break;
      }
      return { items: out, missing };
    } catch (err) {
      log("warn", "friends query failed; no row", { error: errCode(err) });
      return { items: [], missing: 0 };
    } finally {
      addMsSince("friends.queryMs", started);
    }
  }

  /**
   * The row, waiting up to `waitMs` for missing profiles. Never rejects.
   */
  async function rowWithin(viewer: string, waitMs: number): Promise<RowItem[]> {
    const deadline = now() + waitMs;
    const within = async <T,>(p: Promise<T>, fallback: T): Promise<T> => {
      const left = deadline - now();
      if (left <= 0) return fallback;
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        p,
        new Promise<T>((r) => {
          timer = setTimeout(() => r(fallback), left);
        }),
      ]).finally(() => clearTimeout(timer));
    };
    const first = rowWithMissing(viewer);
    // Authors without a cached profile yet: their profiles were just queued;
    // a short wait usually has them (else they show on the next visit).
    if (first.missing === 0 || !profileLoop || first.items.length >= FRIENDS_MAX) return first.items;
    await within(profileLoop, undefined);
    return rowFor(viewer);
  }

  /** `p`, or `fallback` after `ms`. Never rejects. */
  function racing<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
    if (ms <= 0) return Promise.resolve(fallback);
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      p.catch(() => fallback),
      new Promise<T>((r) => {
        timer = setTimeout(() => r(fallback), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  /**
   * Cached profiles of `dids` (people lists: find friends, following),
   * fetching the missing or stale ones through the same one-at-a-time
   * queue, waiting up to `waitMs` for them. Never rejects.
   */
  async function profilesWithin(dids: string[], waitMs: number): Promise<Map<string, FriendProfile>> {
    const t = now();
    const have = store.networkProfiles(dids);
    const due = dids.filter((d) => {
      const p = have.get(d);
      return !p || t - p.fetchedAt >= L.profileTtlMs;
    });
    if (due.length) {
      wantProfiles(due);
      if (profileLoop && due.some((d) => !have.has(d))) await racing(profileLoop, waitMs, undefined);
    }
    return store.networkProfiles(dids);
  }

  /**
   * The viewer's Bluesky follows that are on tvlog (signed in here, or with
   * public logs the server has seen), from the cached follow list; [] unless
   * they turned Bluesky suggestions on. A viewer with none cached waits up
   * to `waitMs` for the first read (a stale one is refreshed in the
   * background). Never rejects.
   */
  async function blueskyFollowsOnTvlog(viewer: string, waitMs: number, limit: number): Promise<string[]> {
    try {
      const state = followsState(viewer);
      if (state === "off") return [];
      if (state === "none") {
        const inflight = followsInflight.get(viewer);
        if (inflight) await racing(inflight, waitMs, false);
      }
      return store.blueskyFollowsOnTvlog(viewer, limit);
    } catch (err) {
      log("warn", "follows on tvlog failed", { error: errCode(err) });
      return [];
    }
  }

  /**
   * The home row's event cards: followed people's recent favorites and
   * public Watchlist adds (the rows /activity shows: network_events holds the
   * tv_show_watchlist shelf only), collapsed like the page's (per person and
   * kind: favorites and adds never share a card). One index query.
   */
  function rowEvents(viewer: string, max: number = FRIENDS_MAX): EventItem[] {
    try {
      const events = store.friendsEvents(viewer, now() - RETENTION_MS, 200);
      return collapseEvents(events).slice(0, max);
    } catch (err) {
      log("warn", "row events failed", { error: errCode(err) });
      return [];
    }
  }

  /**
   * One page of `/activity`: every episode log as its own entry (the home
   * row's run cards are not grouped here; a run card's key is its newest
   * log's, so its anchor lands on that entry), with favorites / Watchlist
   * adds collapsed per person and day, newest first, `limit` at a time. The whole window (≤ 30 days,
   * ≤ activityCandidates logs) is collapsed on every call and then sliced, so
   * a run is never split or repeated across pages. `cursor`: the last item
   * of the previous page ("<createdMs>~<key>"); null for the first page.
   * Names: cached profiles (missing ones queued); the caller waits for them.
   * Never throws.
   */
  function activityPage(
    viewer: string,
    cursor: string | null,
    limit: number,
  ): { items: ActivityCoreItem[]; next: string | null } {
    try {
      syncTvlogFollows(viewer);
      if (!store.hasRowFollows(viewer)) return { items: [], next: null };
      const logs = store.friendsCandidates(viewer, now() - RETENTION_MS, L.activityCandidates);
      const events = store.friendsEvents(viewer, now() - RETENTION_MS, L.activityCandidates);
      const all: ActivityCoreItem[] = [
        // One entry per episode log (the home row groups runs; the page doesn't).
        ...collapseFriendsItems(logs, Number.POSITIVE_INFINITY, -1).map((i) => ({ ...i, kind: "log" as const })),
        ...collapseEvents(events),
      ].sort((a, b) => b.createdMs - a.createdMs || (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
      let start = 0;
      if (cursor) {
        const sep = cursor.indexOf("~");
        const ms = Number(cursor.slice(0, sep));
        const key = cursor.slice(sep + 1);
        const at = all.findIndex((i) => i.key === key);
        // The item is gone (deleted, pruned): resume after its time.
        start = at >= 0 ? at + 1 : all.findIndex((i) => i.createdMs < ms);
        if (start < 0) start = all.length;
      }
      const items = all.slice(start, start + limit);
      const last = items[items.length - 1];
      const next = last && start + limit < all.length ? `${last.createdMs}~${last.key}` : null;
      count("friends.activityQueries");
      return { items, next };
    } catch (err) {
      log("warn", "activity query failed", { error: errCode(err) });
      return { items: [], next: null };
    }
  }

  /**
   * Suggested people for `viewer` (round tiles at the start of the home's
   * Activity row): accounts on tvlog they don't follow on tvlog, whose
   * tile they haven't opened and that was
   * first shown to them under 7 days ago (rendering marks it shown), from
   * two sources: people who follow them on
   * tvlog (no Bluesky involved), and, only when they turned Bluesky
   * suggestions on, their Bluesky follows who are on tvlog. The person only
   * (name, handle, avatar), never their activity: that shows once they are
   * followed. Newest-joined first (store.joinedAt), at most `max`. Waits up
   * to `waitMs` for a first Bluesky read and for missing profiles. Never
   * rejects.
   */
  async function suggestionsWithin(viewer: string, waitMs: number, max: number = L.suggestMax): Promise<Suggestion[]> {
    const deadline = now() + waitMs;
    try {
      const on = followsState(viewer) !== "off";
      if (on && !store.followList(viewer)) {
        const inflight = followsInflight.get(viewer);
        if (inflight) await racing(inflight, Math.max(0, deadline - now()), false);
      }
      const followers = store.tvFollowers(viewer, L.suggestCandidates).map((f) => f.did);
      const bsky = on ? store.blueskyFollowsOnTvlog(viewer, L.suggestCandidates) : [];
      const skip = new Set(store.tvFollowing(viewer, L.tvFollowsMax).map((f) => f.did));
      // A tile is a one-shot announcement: gone once opened, or suggestTtlMs after it was first shown.
      for (const d of store.dismissedSuggestions(viewer, now() - L.suggestTtlMs)) skip.add(d);
      skip.add(viewer);
      const followerSet = new Set(followers);
      const candidates = [...new Set([...followers, ...bsky])]
        .filter((d) => !skip.has(d) && isPlausibleDid(d))
        .slice(0, L.suggestCandidates);
      if (candidates.length === 0) return [];
      const joined = store.joinedAt(candidates);
      const ordered = [...candidates].sort((a, b) => (joined.get(b) ?? 0) - (joined.get(a) ?? 0));
      // Profiles for a few more than needed (some may have no name).
      const top = ordered.slice(0, max * 2);
      const profiles = await profilesWithin(top, Math.max(0, deadline - now()));
      const out: Suggestion[] = [];
      for (const d of top) {
        const p = profiles.get(d);
        // No Bluesky profile name: the handle the index has (signed in here).
        const handle = p?.handle ?? store.getAccount(d)?.handle ?? null;
        const name = friendName(p) || handleAsName(handle);
        if (!name) continue;
        const j = joined.get(d) ?? null;
        out.push({
          did: d,
          name,
          handle,
          avatar: p?.avatar ?? null,
          followsYou: followerSet.has(d),
          joinedAt: j,
          justJoined: j !== null && now() - j <= L.justJoinedMs,
        });
        if (out.length >= max) break;
      }
      store.markSuggestionsShown(viewer, out.map((x) => x.did), now());
      count("friends.suggestionQueries");
      return out;
    } catch (err) {
      log("warn", "suggestions failed; none shown", { error: errCode(err) });
      return [];
    }
  }

  function health() {
    const c = store.networkCounts();
    return {
      knownAccounts: c.accounts,
      rows: c.rows,
      profiles: c.profiles,
      followLists: c.followLists,
      catchupsPending: c.catchupsPending,
      bskySuggestOn: c.bskySuggestOn,
      dismissedSuggestions: c.dismissed,
      tvlogFollows: store.tvFollowTotal(),
      cursorUs: cursorUs ?? loadCursor() ?? 0,
      lastMessageAt,
    };
  }

  return {
    onEvent,
    onGap,
    loadCursor,
    saveCursor,
    flushCursor,
    kickCatchups,
    catchUp,
    discover,
    prune,
    refreshFollows,
    followsState,
    syncTvlogFollows,
    profilesWithin,
    blueskyFollowsOnTvlog,
    suggestionsWithin,
    activityPage,
    rowEvents,
    refreshDirectory,
    directoryWithin,
    wantTvNames,
    rowFor,
    rowWithin,
    wantProfiles,
    health,
    /** Tests: wait for the background queues to drain. */
    async settle(): Promise<void> {
      for (let i = 0; i < 50; i++) {
        const pending = [housekeeping, catchupLoop, profileLoop, tvNameLoop, ...followsInflight.values()].filter(Boolean);
        if (pending.length === 0) return;
        await Promise.all(pending);
      }
    },
    stop(): void {
      stopped = true;
      flushCursor();
    },
  };
}

export type Friends = ReturnType<typeof createFriends>;
