/**
 * The appview's process-wide runtime: opens the store, keeps the index current
 * (backfill → Jetstream → write-through → reconcile) and exposes status.
 *
 * SHADOW MODE: nothing reads the index yet. Every entry point here is
 * fire-and-forget and fail-soft — an appview problem (no data dir, DB locked,
 * stream down, odd record) is logged without record contents and never
 * reaches a page or a write.
 *
 * Who is indexed: only accounts that have signed in to tvlog (an account row
 * is created the first time resolveRouting runs for them).
 *
 * State lives on globalThis: instrumentation and route chunks may each load a
 * copy of this module, and dev HMR reloads it; there must be one DB handle and
 * one Jetstream socket per process.
 */
import path from "node:path";
import type { Agent } from "@atproto/api";
import { dataDir } from "@/lib/durableStore";
import { resolveIdentity } from "@/lib/atproto/identity";
import { setWriteListener, type WriteEvent } from "@/lib/atproto/writeObserver";
import type { RecordRouting } from "@/lib/atproto/routing";
import { DRIVER, openStore, type AccountRow, type Store } from "./store";
import { PUBLIC_COLLECTIONS, WATCH, isIndexedCollection } from "./derive";
import { runBackfill } from "./backfill";
import { createJetstream, type JetEvent, type Jetstream } from "./jetstream";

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
  dids: Set<string>;
  routingByDid: Map<string, AccountRow["routing"]>;
  gapRepairing: boolean;
}

const g = globalThis as unknown as { __tvlogAppview?: AppviewGlobal };
const S: AppviewGlobal = (g.__tvlogAppview ??= {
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
  dids: new Set(),
  routingByDid: new Map(),
  gapRepairing: false,
});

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
  const off = process.env.TVLOG_APPVIEW?.trim().toLowerCase();
  if (off === "0" || off === "off" || off === "false") {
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
    const hosts = process.env.TVLOG_JETSTREAM_HOSTS?.split(",").map((h) => h.trim()).filter(Boolean);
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
    if (S.dids.has(e.did)) requestResync(e.did);
    return;
  }
  if (e.kind !== "commit") return;
  const c = e.commit;
  if (!S.dids.has(c.did)) return;
  if (!(PUBLIC_COLLECTIONS as readonly string[]).includes(c.collection)) return;
  // A spaces account's diary is its space, not stray public watch records.
  if (c.collection === WATCH && S.routingByDid.get(c.did) === "space") return;
  if (c.operation === "delete") {
    store.applyDelete(c.did, c.collection, c.rkey);
  } else {
    if (!c.cid || !c.record) return;
    store.applyUpsert(c.did, c.collection, c.rkey, c.cid, "repo", c.record);
  }
  markTouched(c.did, c.collection, c.rkey);
}

// The stream couldn't resume from a cursor: re-read every public-routed
// account (spaces accounts re-read on their own activity), then trust the
// stream from the moment it opened.
async function repairGap(openedUs: number): Promise<void> {
  const store = S.store;
  if (!store || S.gapRepairing) return;
  S.gapRepairing = true;
  try {
    let ok = true;
    for (const a of store.listAccounts()) {
      if (a.routing !== "public") continue;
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
    if (e.collection === WATCH) {
      const routing = S.routingByDid.get(e.did);
      if ((routing === "space") !== (source === "space")) return;
    }
    if (e.op === "delete") store.applyDelete(e.did, e.collection, e.rkey);
    else store.applyUpsert(e.did, e.collection, e.rkey, e.cid, source, e.record);
    markTouched(e.did, e.collection, e.rkey);
  } catch (err) {
    logError("write-through failed (reconcile will repair)", err);
  }
}

// Re-read an account soon: now if it's public (no session needed), else on
// its next request.
function requestResync(did: string): void {
  if (S.routingByDid.get(did) === "public") void backfill(did, null, "resync");
  else S.dirty.add(did);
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
  S.lastAttempt.set(did, Date.now());
  S.dirty.delete(did);
  const p = (async () => {
    const account = store.getAccount(did);
    if (!account) return;
    if (!account.pds) {
      const id = await resolveIdentity(did);
      store.upsertAccount({ ...account, pds: id.pdsUrl, handle: id.handle ?? account.handle });
    }
    const fresh = store.getAccount(did) as AccountRow;
    const r = await runBackfill({ store, account: fresh, userAgent, touched });
    if (fresh.routing === "space" && userAgent) S.lastSpaceSync.set(did, Date.now());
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
  })();
  const tracked = p
    .catch((err) => {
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

// --- request hooks ----------------------------------------------------------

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
  session: { handle?: string; pdsUrl?: string },
  routing: RecordRouting,
): void {
  try {
    const store = getStore();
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

// --- status -----------------------------------------------------------------

/** Non-sensitive summary for /api/healthz: no DIDs, no contents. */
export function appviewHealth(): {
  enabled: boolean;
  driver: string;
  disabledReason?: string;
  schemaVersion?: number;
  accounts?: number;
  jetstream?: { state: string; connected: boolean; cursorAgeSeconds: number | null };
} {
  try {
    const store = getStore();
    if (!store) return { enabled: false, driver: DRIVER, disabledReason: S.disabledReason ?? "disabled" };
    const cursor = Number(store.getState(CURSOR_KEY) ?? 0);
    const js = S.jet?.status();
    return {
      enabled: true,
      driver: DRIVER,
      schemaVersion: store.schemaVersion(),
      accounts: store.countAccounts(),
      jetstream: {
        state: js?.state ?? "not-started",
        connected: js?.state === "open",
        cursorAgeSeconds: cursor ? Math.round((Date.now() * 1000 - cursor) / 1e6) : null,
      },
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
