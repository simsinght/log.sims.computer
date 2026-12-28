/**
 * The appview's process-wide runtime: opens the store, keeps the index current
 * (backfill → Jetstream → write-through → reconcile) and exposes status.
 *
 * Every entry point here is fire-and-forget and fail-soft — an appview
 * problem (no data dir, DB locked, stream down, odd record) is logged without
 * record contents and never reaches a page or a write. Pages read the index
 * through ./readers, and only for an account that readyStore() vouches for;
 * otherwise they take their original PDS path.
 *
 * Who is indexed: only accounts that have signed in to tvlog (an account row
 * is created the first time resolveRouting runs for them).
 *
 * State lives on globalThis: instrumentation and route chunks may each load a
 * copy of this module, and dev HMR reloads it; there must be one DB handle and
 * one Jetstream socket per process.
 */
import { popfeedListsPresent, popfeedReadOn } from "@/lib/sources/read";
import path from "node:path";
import type { Agent } from "@atproto/api";
import { dataDir } from "@/lib/durableStore";
import { resolveIdentity } from "@/lib/atproto/identity";
import { setWriteListener, type WriteEvent } from "@/lib/atproto/writeObserver";
import { observeRouting, type RecordRouting } from "@/lib/atproto/routing";
import { observeSignIn } from "@/lib/atproto/spaces";
import { DRIVER, openStore, type AccountRow, type Store } from "./store";
import { FOLLOW, LIST, LIST_ITEM, PUBLIC_COLLECTIONS, WATCH, isIndexedCollection } from "./derive";
import { runBackfill } from "./backfill";
import { createJetstream, jetstreamHealth, type JetEvent, type Jetstream } from "./jetstream";
import { count } from "@/lib/metrics/counters";
import { didFromFollowRkey } from "@/lib/follows";
import { notifyFollow, retractFollow } from "@/lib/notifications/record";
import {
  LIST_COPY_MIGRATION,
  copyListsFromPopfeed,
  noteCopied,
  sessionCanWriteLists,
} from "@/lib/atproto/listCopy";
import { inRoot } from "@/lib/rootContext";
import { onShowDetail } from "@/lib/showDetailObserver";
import { singleton } from "@/lib/singleton";
import { appviewOff, jetstreamHosts, listCopyOff } from "@/lib/config";

const DB_FILE = "appview.sqlite";
const CURSOR_KEY = "jetstream.cursor_us";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// Re-read everything at least this often (repairs any drift).
const RECONCILE_EVERY_MS = 24 * HOUR;
// ...or sooner, on sign-in, if the last one is older than this.
const RECONCILE_ON_SIGNIN_MS = 6 * HOUR;
// Spaces accounts (no firehose): re-read while the user is active.
const SPACE_RESYNC_MS = 15 * MINUTE;
// Don't retry a failed backfill more often than this.
const RETRY_FAILED_MS = 5 * MINUTE;
const RECONCILE_TICK_MS = 30 * MINUTE;
// Don't retry a failed list copy more often than this. A copy paused for the
// write budget (an hourly window, usually) goes again at the time it names
// instead (S.migrationNotBefore).
const RETRY_MIGRATION_MS = 15 * MINUTE;
// Readers stop trusting a public account's index once the stream has been
// down this long (writes from other clients would be missing).
const INGEST_GRACE_MS = 5 * MINUTE;

type InitState = "uninitialized" | "ready" | "disabled";

interface AppviewGlobal {
  init: InitState;
  disabledReason: string | null;
  store: Store | null;
  jet: Jetstream | null;
  started: boolean;
  reconcileTimer: ReturnType<typeof setInterval> | null;
  running: Map<string, Promise<void>>;
  touched: Map<string, Set<string>>;
  lastAttempt: Map<string, number>;
  lastSpaceSync: Map<string, number>;
  signIns: Map<string, number>;
  dirty: Set<string>;
  // did -> when the index was found to be missing something (a #sync, a batch
  // write without results, a failed apply, a stream gap). Cleared by a
  // backfill that started after it; readers fall back while it is set.
  stale: Map<string, number>;
  dids: Set<string>;
  routingByDid: Map<string, AccountRow["routing"]>;
  gapRepairing: boolean;
  // The one-time list copy from Popfeed (see migrateLists): in flight, last
  // attempt, and — only when there is no store to record it in — done this
  // process.
  migrating: Set<string>;
  migrationAttempt: Map<string, number>;
  migrationNotBefore: Map<string, number>;
  migratedNoStore: Set<string>;
}

const S: AppviewGlobal = singleton("__tvlogAppview", (): AppviewGlobal => ({
  init: "uninitialized",
  disabledReason: null,
  store: null,
  jet: null,
  started: false,
  reconcileTimer: null,
  running: new Map(),
  touched: new Map(),
  lastAttempt: new Map(),
  lastSpaceSync: new Map(),
  signIns: new Map(),
  dirty: new Set(),
  stale: new Map(),
  dids: new Set(),
  routingByDid: new Map(),
  gapRepairing: false,
  migrating: new Set(),
  migrationAttempt: new Map(),
  migrationNotBefore: new Map(),
  migratedNoStore: new Set(),
}));

S.stale ??= new Map();
S.migrating ??= new Set();
S.migrationAttempt ??= new Map();
S.migrationNotBefore ??= new Map();
S.migratedNoStore ??= new Set();

function log(msg: string, fields?: Record<string, unknown>): void {
  if (fields) console.info(`[appview] ${msg}`, fields);
  else console.info(`[appview] ${msg}`);
}

function errInfo(err: unknown): string {
  const e = err as { name?: string; status?: number; error?: string; code?: string };
  return [e?.name, e?.status, e?.error, e?.code].filter((x) => x !== undefined && x !== "").join(":") || "unknown";
}

function logError(msg: string, err: unknown, fields?: Record<string, unknown>): void {
  // Error names/codes only: messages can echo request or record details.
  console.error(`[appview] ${msg}`, { ...fields, error: errInfo(err) });
}

/** The store, opening it on first use. Null when the appview is disabled. */
export function getStore(): Store | null {
  if (S.init === "ready") return S.store;
  if (S.init === "disabled") return null;
  S.init = "disabled";
  if (appviewOff()) {
    S.disabledReason = "TVLOG_APPVIEW=off";
    return null;
  }
  const dir = dataDir();
  if (!dir) {
    S.disabledReason = "no TVLOG_DATA_DIR";
    return null;
  }
  try {
    S.store = openStore(path.join(dir, DB_FILE));
    S.init = "ready";
    S.disabledReason = null;
    for (const a of S.store.listAccounts()) {
      S.dids.add(a.did);
      S.routingByDid.set(a.did, a.routing);
    }
    setWriteListener(onWrite);
    // Every show detail tvlog reads keeps its genres for History's genre
    // filter (show_meta): no request of its own.
    const store = S.store;
    onShowDetail((d) => {
      try {
        store.putShowMeta(d.tmdbId, d, Date.now());
      } catch (err) {
        noteIndexReadFailure(err);
      }
    });
    log("store open", { driver: DRIVER, schema: S.store.schemaVersion(), accounts: S.dids.size });
    return S.store;
  } catch (err) {
    S.store = null;
    S.disabledReason = "store failed to open";
    logError("store failed to open; appview disabled", err);
    return null;
  }
}

/**
 * Server start (instrumentation.ts, Node runtime): open the store, start the
 * Jetstream subscription and the reconcile timer. Idempotent per process.
 */
export function startAppview(): void {
  try {
    const store = getStore();
    if (!store || S.started) return;
    S.started = true;
    // Ops/testing override: comma-separated wss:// hosts.
    const hosts = jetstreamHosts();
    S.jet = createJetstream({
      hosts,
      collections: PUBLIC_COLLECTIONS,
      dids: () => [...S.dids],
      loadCursor: () => {
        const v = store.getState(CURSOR_KEY);
        return v ? Number(v) : null;
      },
      saveCursor: (t) => saveCursor(store, t),
      onEvent,
      onGap: (openedUs) => void repairGap(openedUs),
      log: (m, f) => log(`jetstream ${m}`, f),
    });
    S.jet.start();
    S.reconcileTimer = setInterval(() => void reconcileDue(), RECONCILE_TICK_MS);
    S.reconcileTimer.unref?.();
  } catch (err) {
    logError("start failed", err);
  }
}

function saveCursor(store: Store, t: number): void {
  const prev = Number(store.getState(CURSOR_KEY) ?? 0);
  if (t > prev) store.setState(CURSOR_KEY, String(t));
}

// --- Jetstream --------------------------------------------------------------

function markTouched(did: string, collection: string, rkey: string): void {
  S.touched.get(did)?.add(`${collection}/${rkey}`);
}

function onEvent(e: JetEvent): void {
  const store = S.store;
  if (!store) return;
  if (e.kind === "resync") {
    if (S.dids.has(e.did)) {
      count("jetstream.resyncs");
      requestResync(e.did);
    } else count("jetstream.ignored");
    return;
  }
  if (e.kind !== "commit") return void count("jetstream.ignored");
  const c = e.commit;
  if (
    !S.dids.has(c.did) ||
    !(PUBLIC_COLLECTIONS as readonly string[]).includes(c.collection) ||
    // A spaces account's diary is its space, not stray public watch records.
    (c.collection === WATCH && S.routingByDid.get(c.did) === "space")
  ) {
    count("jetstream.ignored");
    return;
  }
  try {
    if (c.operation === "delete") {
      const removed = store.applyDelete(c.did, c.collection, c.rkey);
      count(removed ? "jetstream.applied" : "jetstream.duplicate");
      if (removed && c.collection === FOLLOW) followChanged(c.did, c.rkey);
      liveSocial(store, c.did, c.collection, c.rkey, removed ? "deleted" : null);
    } else {
      if (!c.cid || !c.record) return void count("jetstream.ignored");
      const r = store.applyUpsert(c.did, c.collection, c.rkey, c.cid, "repo", c.record);
      count(r === "inserted" || r === "updated" ? "jetstream.applied" : r === "unchanged" ? "jetstream.duplicate" : "jetstream.ignored");
      if ((r === "inserted" || r === "updated") && c.collection === FOLLOW) followChanged(c.did, c.rkey);
      liveSocial(store, c.did, c.collection, c.rkey, r === "inserted" ? "inserted" : null);
    }
  } catch (err) {
    // The index now misses this commit: readers fall back until a re-read.
    logError("live apply failed; re-reading account", err);
    requestResync(c.did);
    return;
  }
  markTouched(c.did, c.collection, c.rkey);
}

// A follow (the record key IS the subject's DID) changed: friends-only
// notes keep both sides' member lists in step. They register here
// (src/lib/friendsNotes/server.ts startFriendsNotes, at server start), so the
// appview doesn't import them.
const followObserver = singleton<{ fn?: (did: string, subject: string) => void }>("__tvlogFollowObserver", () => ({}));

export function observeFollowChanges(fn: (did: string, subject: string) => void): void {
  followObserver.fn = fn;
}

function followChanged(did: string, subject: string): void {
  try {
    followObserver.fn?.(did, subject);
  } catch {
    // never in the way of indexing
  }
}

/**
 * Notifications and like cascades from a LIVE change (write-through or the
 * stream; never a backfill, which would replay old follows): a new follow
 * notifies its subject, a deleted one retracts that; a deleted log takes its
 * note's likes and replies (and their notifications) with it. Never throws.
 */
function liveSocial(store: Store, did: string, collection: string, rkey: string, change: "inserted" | "deleted" | null): void {
  if (!change) return;
  try {
    if (collection === FOLLOW) {
      const subject = didFromFollowRkey(rkey);
      if (!subject || subject === did) return;
      if (change === "inserted") {
        // Only when the record derived into a follow edge (a valid one).
        if (store.tvFollows(did, subject)) notifyFollow(store, did, subject);
      } else retractFollow(store, did, subject);
    } else if (collection === WATCH && change === "deleted") {
      store.likesDeleteSubject(did, rkey);
      store.repliesDeleteSubject(did, rkey);
    }
  } catch {
    // never in the way of indexing
  }
}

// The stream couldn't resume from a cursor: re-read every public-routed
// account (spaces accounts re-read on their own activity), then trust the
// stream from the moment it opened.
async function repairGap(openedUs: number): Promise<void> {
  const store = S.store;
  if (!store || S.gapRepairing) return;
  S.gapRepairing = true;
  count("jetstream.gapRepairs");
  try {
    let ok = true;
    const accounts = store.listAccounts().filter((a) => a.routing === "public");
    // Commits from the gap are missing until each re-read lands.
    for (const a of accounts) markStale(a.did);
    for (const a of accounts) {
      ok = (await backfill(a.did, null, "gap")) && ok;
    }
    if (ok) saveCursor(store, openedUs);
  } catch (err) {
    logError("gap repair failed", err);
  } finally {
    S.gapRepairing = false;
  }
}

// --- write-through ----------------------------------------------------------

function onWrite(e: WriteEvent): void {
  const store = S.store;
  if (!store || !S.dids.has(e.did)) return;
  try {
    if (e.op === "unknownBatch") {
      requestResync(e.did);
      return;
    }
    if (!isIndexedCollection(e.collection)) return;
    const source = e.dest.kind === "space" ? "space" : "repo";
    // A Friends or Private list (src/lib/listHomes.ts) lives in a space and
    // must never reach the list tables other viewers' queries read; and a
    // space delete at the same key as a public record (a list moving
    // between homes) must not remove the public row.
    if ((e.collection === LIST || e.collection === LIST_ITEM) && source === "space") return;
    if (e.collection === WATCH) {
      const routing = S.routingByDid.get(e.did);
      if ((routing === "space") !== (source === "space")) return;
    }
    if (e.op === "delete") {
      const removed = store.applyDelete(e.did, e.collection, e.rkey);
      liveSocial(store, e.did, e.collection, e.rkey, removed ? "deleted" : null);
    } else {
      const r = store.applyUpsert(e.did, e.collection, e.rkey, e.cid, source, e.record);
      liveSocial(store, e.did, e.collection, e.rkey, r === "inserted" ? "inserted" : null);
    }
    count("appview.writeThrough");
    if (e.collection === FOLLOW) followChanged(e.did, e.rkey);
    markTouched(e.did, e.collection, e.rkey);
  } catch (err) {
    // The index lacks the app's own write: readers must not answer from it
    // (read-your-writes) until a re-read repairs it.
    logError("write-through failed; re-reading account", err);
    requestResync(e.did);
  }
}

// Re-read an account soon: now if it's public (no session needed), else on
// its next request.
function requestResync(did: string): void {
  markStale(did);
  if (S.routingByDid.get(did) === "public") void backfill(did, null, "resync");
  else S.dirty.add(did);
}

function markStale(did: string): void {
  S.stale.set(did, Date.now());
}

// --- backfill / reconcile ---------------------------------------------------

/** Runs (or joins) a backfill for `did`. Resolves true on success. Never throws. */
function backfill(did: string, userAgent: Agent | null, why: string): Promise<boolean> {
  const inflight = S.running.get(did);
  if (inflight) return inflight.then(() => true, () => false);
  const store = S.store;
  if (!store) return Promise.resolve(false);
  const touched = new Set<string>();
  S.touched.set(did, touched);
  const startedAt = Date.now();
  S.lastAttempt.set(did, startedAt);
  S.dirty.delete(did);
  count("appview.backfills");
  if (why === "reconcile") count("appview.reconciles");
  const p = inRoot(async () => {
    const account = store.getAccount(did);
    if (!account) return;
    if (!account.pds) {
      const id = await resolveIdentity(did);
      store.upsertAccount({ ...account, pds: id.pdsUrl, handle: id.handle ?? account.handle });
    }
    const fresh = store.getAccount(did) as AccountRow;
    const r = await runBackfill({ store, account: fresh, userAgent, touched });
    count("appview.backfillPages", r.pages);
    count("appview.backfillRecords", r.records);
    count("appview.backfillMs", r.ms);
    if (fresh.routing === "space" && userAgent) S.lastSpaceSync.set(did, Date.now());
    // A re-read that skipped a collection (space, no agent) proves nothing.
    if (r.skippedCollections.length === 0) {
      const staleAt = S.stale.get(did);
      if (staleAt !== undefined && staleAt <= startedAt) S.stale.delete(did);
    }
    log("backfill complete", {
      why,
      pages: r.pages,
      records: r.records,
      ms: r.ms,
      inserted: r.inserted,
      updated: r.updated,
      unchanged: r.unchanged,
      deleted: r.deleted,
      skipped: r.skippedCollections.length,
    });
  });
  const tracked = p
    .catch((err) => {
      count("appview.backfillFailures");
      logError("backfill failed", err, { why });
      try {
        store.markBackfillFailed(did, errInfo(err));
      } catch {
        // store itself failing: nothing more to do
      }
      throw err;
    })
    .finally(() => {
      S.running.delete(did);
      S.touched.delete(did);
      // Marked stale while this ran (it may not have seen the change): go
      // again for a public account; a spaces one re-reads on its next visit.
      const staleAt = S.stale.get(did);
      if (staleAt !== undefined && staleAt > startedAt) {
        if (S.routingByDid.get(did) === "public") {
          setTimeout(() => void backfill(did, null, "stale-again"), 1000).unref?.();
        } else {
          S.dirty.add(did);
        }
      }
    });
  S.running.set(did, tracked);
  return tracked.then(() => true, () => false);
}

async function reconcileDue(): Promise<void> {
  const store = S.store;
  if (!store) return;
  try {
    const now = Date.now();
    for (const a of store.listAccounts()) {
      // Spaces accounts need the user's agent; they re-read on activity.
      if (a.routing !== "public") continue;
      if (a.lastReconcileAt && now - a.lastReconcileAt < RECONCILE_EVERY_MS) continue;
      const last = S.lastAttempt.get(a.did) ?? 0;
      if (now - last < RETRY_FAILED_MS) continue;
      await backfill(a.did, null, "reconcile");
    }
  } catch (err) {
    logError("reconcile tick failed", err);
  }
}

// --- the list copy from Popfeed --------------------------------------------

/**
 * Copies the account's Popfeed TV shelves and tvlog-made custom lists into
 * at.stim.tv.list / .listItem (src/lib/atproto/listCopy) once, in the
 * background, then re-reads the account so the index holds them. Only for a
 * session whose token may write the new collections: one granted before the
 * move skips it quietly (no PDS call, nothing recorded) and its pages read
 * the Popfeed records through the same plan meanwhile, until the user signs
 * in again (the app asks; src/components/ReauthPrompt.tsx). The first list
 * write runs the same copy itself if this hasn't (ensureOwnLists).
 * TVLOG_LIST_COPY=off holds it (ops switch). Completion is recorded per account in the store (in memory when the
 * appview is off), so later requests skip it. A failure is logged and
 * retried on a later request. Never throws.
 */
function migrateLists(agent: Agent, routing: RecordRouting, store: Store | null): void {
  const did = routing.ownerDid;
  // Ops switch: TVLOG_LIST_COPY=off holds the background copy (pages keep
  // showing the Popfeed records through the plan; a list write still runs
  // the copy for its own account first, ensureOwnLists).
  if (listCopyOff()) return;
  // Read-through (src/lib/sources): Popfeed's records are read where they
  // live; nothing is copied.
  if (popfeedReadOn()) return;
  try {
    if (S.migrating.has(did)) return;
    if (store ? store.migrationCompletedAt(did, LIST_COPY_MIGRATION) !== null : S.migratedNoStore.has(did)) {
      noteCopied(did);
      return;
    }
    const now = Date.now();
    if (now - (S.migrationAttempt.get(did) ?? 0) < RETRY_MIGRATION_MS) return;
    if (now < (S.migrationNotBefore.get(did) ?? 0)) return;
    S.migrationAttempt.set(did, now);
    S.migrating.add(did);
  } catch (err) {
    logError("list copy check failed", err);
    return;
  }
  void inRoot(async () => {
    try {
      // A token from before the move can't write the new collections: stop
      // here, quietly, and let it try again after the user signs in again.
      if (!(await sessionCanWriteLists(agent))) {
        S.migrationAttempt.delete(did);
        return;
      }
      const r = await copyListsFromPopfeed(agent, did);
      if (r.status === "paused") {
        // The account's write budget is down to the reserve kept for
        // interactive writes (src/lib/atproto/writeBudget). Go on after the
        // reset, on a later request; never sooner than the usual retry.
        S.migrationNotBefore.set(did, r.until);
        log("list copy paused for the write budget", {
          written: r.written,
          pending: r.pending,
          resumeInSeconds: Math.max(0, Math.ceil((r.until - Date.now()) / 1000)),
        });
        return;
      }
      noteCopied(did);
      const detail = JSON.stringify({
        already: r.already,
        lists: r.lists,
        items: r.items,
        itemsAlreadyThere: r.itemsAlreadyThere,
        skipped: r.skipped,
      });
      if (store) store.markMigrationDone(did, LIST_COPY_MIGRATION, Date.now(), detail);
      else S.migratedNoStore.add(did);
      log("list copy complete", {
        already: r.already,
        lists: r.lists,
        items: r.items,
        itemsAlreadyThere: r.itemsAlreadyThere,
        skipped: r.skipped,
      });
      // Re-read so the index has the copied records (joins a running
      // backfill, which then goes again because of the stale mark).
      if (store && S.dids.has(did) && !r.already) {
        markStale(did);
        void backfill(did, agent, "list-copy");
      }
    } catch (err) {
      logError("list copy failed; will retry", err);
    } finally {
      S.migrating.delete(did);
    }
  });
}

// --- request hooks ----------------------------------------------------------

// Routing and sign-in tell the appview through these (src/lib/atproto/
// routing.ts, spaces.ts), so those lower layers don't import this module.
// Registered when this module loads: at server start (instrumentation.ts).
observeRouting(noteRouting);
observeSignIn(noteSignIn);

/** Sign-in hook: the next routing call reconciles if the index is a bit old. */
export function noteSignIn(did: string | undefined): void {
  if (!did) return;
  try {
    if (!getStore()) return;
    S.signIns.set(did, Date.now());
  } catch {
    // never break sign-in
  }
}

/**
 * Routing hook (resolveRouting, i.e. every signed-in page or API call that
 * touches records): registers the account and kicks a backfill when there is
 * none yet, the routing changed, a reconcile is due, or (spaces accounts) the
 * last re-read is older than SPACE_RESYNC_MS. Returns immediately.
 */
export function noteRouting(
  agent: Agent,
  session: { handle?: string; pdsUrl?: string; oauthClient?: string },
  routing: RecordRouting,
): void {
  try {
    const store = getStore();
    // Once per account, before (and independent of) indexing it.
    migrateLists(agent, routing, store);
    if (!store) return;
    // Write-through and the stream need a running appview; dev without
    // instrumentation, or a module reload, starts it here.
    if (!S.started) startAppview();
    const did = routing.ownerDid;
    const kind = routing.diary.kind === "space" ? "space" : "public";
    const diarySpace = routing.diary.kind === "space" ? routing.diary.spaceUri : null;
    const watchlistSpace = routing.watchlist.mode === "space" ? routing.watchlist.spaceUri : null;

    const prev = store.getAccount(did);
    const changed =
      !prev ||
      prev.routing !== kind ||
      prev.diarySpace !== diarySpace ||
      prev.watchlistSpace !== watchlistSpace ||
      (!!session.handle && prev.handle !== session.handle);
    if (changed) {
      store.upsertAccount({
        did,
        handle: session.handle ?? null,
        pds: session.pdsUrl ?? prev?.pds ?? null,
        routing: kind,
        diarySpace,
        watchlistSpace,
      });
      S.routingByDid.set(did, kind);
      if (!S.dids.has(did)) {
        S.dids.add(did);
        S.jet?.refresh();
      }
    }
    const account = store.getAccount(did);
    if (!account || S.running.has(did)) return;

    const now = Date.now();
    const since = (t: number | null | undefined) => (t ? now - t : Infinity);
    const lastAttempt = S.lastAttempt.get(did);
    let why: string | null = null;
    if (account.backfillState !== "complete") {
      if (since(lastAttempt) > RETRY_FAILED_MS) why = "initial";
    } else if (prev && (prev.routing !== kind || prev.diarySpace !== diarySpace || prev.watchlistSpace !== watchlistSpace)) {
      why = "routing-changed";
      // The diary now lives elsewhere: the indexed copy is the old one.
      markStale(did);
    } else if (S.dirty.has(did)) {
      why = "dirty";
    } else if (since(account.lastReconcileAt) > RECONCILE_EVERY_MS) {
      why = "reconcile";
    } else if (S.signIns.has(did) && since(account.lastReconcileAt) > RECONCILE_ON_SIGNIN_MS) {
      why = "sign-in";
    } else if (kind === "space" && since(S.lastSpaceSync.get(did) ?? account.lastReconcileAt) > SPACE_RESYNC_MS) {
      why = "space-resync";
    }
    S.signIns.delete(did);
    if (why) void backfill(did, agent, why);
  } catch (err) {
    logError("routing hook failed", err);
  }
}

// --- readiness ----------------------------------------------------------------

export type Readiness =
  | { ready: true }
  | {
      ready: false;
      reason:
        | "disabled"
        | "no-account"
        | "backfill-not-complete"
        | "stale"
        | "lists-not-copied"
        | "popfeed-source"
        | "routing-mismatch"
        | "spaces-not-served"
        | "ingest-down"
    | "read-failed"
        | "error";
    };

/**
 * THE rule for whether pages may answer `did`'s reads from the index (the one
 * definition; ./readers asks it on every read):
 *  - the appview is enabled and the account is registered;
 *  - a full backfill has completed at least once (a later re-read swaps in
 *    atomically, so the index stays readable while one runs);
 *  - nothing has marked it stale since (a #sync, a batch write without
 *    results, a failed write-through or live apply, a stream gap, a routing
 *    change) — cleared by a re-read that started after the mark;
 *  - when the caller knows the request's routing, the index was built for
 *    the same routing;
 *  - public-repo accounts: the Jetstream socket is open, or has been down for
 *    under INGEST_GRACE_MS (other clients' writes arrive through it);
 *  - spaces-routed accounts: never served from the index (their path can't
 *    be tested here, so they keep the PDS readers). Serving them would also
 *    need a freshness rule (the last authenticated re-read, S.lastSpaceSync).
 * Never throws.
 */
// A read query that throws (file locked past the busy timeout, I/O error, the
// file gone) trips this for a minute: every reader answers from the PDS until
// it clears, instead of failing page after page on the same broken store.
const READ_FAILURE_COOLDOWN_MS = 60_000;
const readFailure = singleton("__tvlogIndexReadFailure", () => ({ until: 0 }));

/** Called by a reader whose index query threw; logs the error code only. */
export function noteIndexReadFailure(err: unknown): void {
  readFailure.until = Date.now() + READ_FAILURE_COOLDOWN_MS;
  const e = err as { code?: string; name?: string };
  console.error("[appview] index read failed; serving from the PDS", {
    code: e?.code ?? e?.name ?? "unknown",
  });
}

export function indexReadiness(did: string, routing?: RecordRouting): Readiness {
  try {
    if (readFailure.until > Date.now()) {
      return { ready: false, reason: "read-failed" };
    }
    const store = getStore();
    if (!store) return { ready: false, reason: "disabled" };
    const account = store.getAccount(did);
    if (!account) return { ready: false, reason: "no-account" };
    if (account.backfillCompletedAt === null) {
      return { ready: false, reason: "backfill-not-complete" };
    }
    if (S.stale.has(did) || S.dirty.has(did)) return { ready: false, reason: "stale" };
    if (routing) {
      const kind = routing.diary.kind === "space" ? "space" : "public";
      const diarySpace = routing.diary.kind === "space" ? routing.diary.spaceUri : null;
      const watchlistSpace = routing.watchlist.mode === "space" ? routing.watchlist.spaceUri : null;
      if (
        account.routing !== kind ||
        account.diarySpace !== diarySpace ||
        account.watchlistSpace !== watchlistSpace
      ) {
        return { ready: false, reason: "routing-mismatch" };
      }
    }
    const now = Date.now();
    if (account.routing === "space") {
      return { ready: false, reason: "spaces-not-served" };
    }
    const js = S.jet?.status();
    if (!js) return { ready: false, reason: "ingest-down" };
    if (js.state !== "open" && (js.downSince === null || now - js.downSince > INGEST_GRACE_MS)) {
      return { ready: false, reason: "ingest-down" };
    }
    return { ready: true };
  } catch (err) {
    logError("readiness check failed", err);
    return { ready: false, reason: "error" };
  }
}

/** The store when `did`'s index is ready to answer reads (indexReadiness), else null. */
export function readyStore(did: string, routing?: RecordRouting): Store | null {
  return indexReadiness(did, routing).ready ? S.store : null;
}

/** indexReadiness for list reads: also needs the account's own lists indexed. */
export function listReadiness(did: string, routing?: RecordRouting): Readiness {
  const r = indexReadiness(did, routing);
  if (!r.ready) return r;
  // The index holds tvlog's own records only: an account whose Popfeed
  // records hold shelves (or not read yet in this process) reads its lists
  // from the PDS path, where the sources are merged (src/lib/sources).
  if (popfeedListsPresent(did) !== false) return { ready: false, reason: "popfeed-source" };
  try {
    return S.store?.hasOwnLists(did) ? r : { ready: false, reason: "lists-not-copied" };
  } catch (err) {
    noteIndexReadFailure(err);
    return { ready: false, reason: "read-failed" };
  }
}

/**
 * The store when `did`'s LIST reads may come from the index: readyStore,
 * and the account's own lists (at.stim.tv.list) are in it, i.e. its copy
 * from Popfeed has finished and been indexed. Until then list readers take
 * the PDS path, which shows what the copy would write (listCopy
 * readListRecords), so nothing reads empty in between.
 */
export function readyListStore(did: string, routing?: RecordRouting): Store | null {
  return listReadiness(did, routing).ready ? S.store : null;
}

// --- status -----------------------------------------------------------------

/** Non-sensitive summary for /api/healthz: no DIDs, no contents. */
export function appviewHealth(): {
  enabled: boolean;
  driver: string;
  disabledReason?: string;
  schemaVersion?: number;
  accounts?: number;
  jetstream?: ReturnType<typeof jetstreamHealth>;
} {
  try {
    const store = getStore();
    if (!store) return { enabled: false, driver: DRIVER, disabledReason: S.disabledReason ?? "disabled" };
    const cursor = Number(store.getState(CURSOR_KEY) ?? 0);
    return {
      enabled: true,
      driver: DRIVER,
      schemaVersion: store.schemaVersion(),
      accounts: store.countAccounts(),
      jetstream: jetstreamHealth(S.jet?.status(), cursor),
    };
  } catch (err) {
    logError("health failed", err);
    return { enabled: false, driver: DRIVER, disabledReason: "error" };
  }
}

/** Process-level details for the signed-in caller's status route. */
export function appviewRuntime() {
  return {
    jetstream: S.jet?.status() ?? null,
    backfillRunningFor: (did: string) => S.running.has(did),
    waitForBackfill: (did: string) => S.running.get(did)?.then(() => true, () => false) ?? Promise.resolve(true),
    forceBackfill: (did: string, agent: Agent) => backfill(did, agent, "manual"),
  };
}
