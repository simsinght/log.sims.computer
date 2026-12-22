/**
 * Import-job registry for the web flow. One job per account (keyed by DID)
 * enforces single-flight; the status endpoint reads the live job. Kept on
 * globalThis so Next's dev HMR doesn't spawn a second registry. Idempotency
 * comes from the importer's plan (every run re-reads the account and skips
 * what is written), which is also what makes a resumed job safe.
 *
 * Tiers (src/lib/tiers): a friend's import starts at once with the importer's
 * normal pace. A guest's import is "queued" until the one guest slot is free
 * (src/lib/tiers/importQueue.ts), then runs slowly (GUEST_PACE). A queued job
 * is durable like a running one and queues again after a restart.
 *
 * The account's PDS write budget (src/lib/atproto/writeBudget) paces every
 * import on top of the tier's pace: the importer waits, sometimes for hours,
 * rather than run the budget below the reserve kept for interactive logging.
 * The job says so (progress.rateLimitedUntil / pausedReason) and carries an
 * up-front estimate of how long the plan takes.
 *
 * Restarts: a confirmed import is durable (./durable.ts, ./jobStore.ts).
 * Before its first write the job is stored in the data dir with the export
 * normalised to what the import writes (never the uploaded file, never note
 * text) and a lease held by this process. A SIGTERM stops it between writes
 * (./resume.ts); the next process plans it again against the account and
 * continues, so nothing already written is written twice. The row is deleted
 * when the import finishes or fails. Without TVLOG_DATA_DIR imports stay in
 * memory and a restart drops them, as before.
 *
 * Imports interrupted by a build from before durable jobs left only a marker
 * (the "import-jobs" key/value store): the status endpoint still reports those
 * as interrupted at that count, and re-uploading the same file continues it.
 *
 * Web-only (never strip-typed by the CLI), so ordinary TS is fine here.
 */
import type { Agent } from "@atproto/api";
import type { ImportCounts, ImportPlan, ImportProgress, ImportResult, ImportScope } from "./importer.ts";
import { ImportStoppedError, emptyRatingCounts, executeImport, planPoints, replanRatings, writeFailureKind, type ImportPace } from "./importer.ts";
import { sessionCanRate } from "@/lib/atproto/ratings";
import { toStoredExport } from "./storedExport.ts";
import { planImport } from "./planServer.ts";
import { CHECKPOINT_MS, LEASE_MS, leaseOwner, withStore } from "./durable.ts";
import { ReauthRequiredError } from "@/lib/atproto/scopes";
import { agentHost } from "@/lib/atproto/write";
import { forgetOwnLists } from "@/lib/ownLists";
import { importEstimateMessage, isBlueskyHost, reportsLimits } from "@/lib/atproto/writeBudget";
import { openKeyValueMap } from "@/lib/durableStore";
import { createImportQueue } from "@/lib/tiers/importQueue";
import {
  GUEST_IMPORT_BATCH_PAUSE_MS,
  GUEST_IMPORT_SLOTS,
  GUEST_IMPORT_TMDB_CONCURRENCY,
  GUEST_IMPORT_TMDB_PAUSE_MS,
  GUEST_IMPORT_WRITE_PAUSE_MS,
} from "@/lib/tiers/limits";
import { invalidateWatchIndex } from "@/lib/watchIndex";
import { invalidateListItems } from "@/lib/atproto/listItemCache";
import { count } from "@/lib/metrics/counters";
import { singleton } from "@/lib/singleton";
import { isShuttingDown } from "@/lib/shutdown";

// "ready": parsed and planned, waiting for the user to confirm (the preview);
// nothing has been written. The plan (the parsed export) is held in memory
// for READY_TTL_MS, like a queued job's.
export type JobPhase = "parsing" | "ready" | "queued" | "importing" | "done" | "error";

/** How long a previewed import waits for its confirmation. */
export const READY_TTL_MS = 30 * 60 * 1000;
export type JobTier = "friend" | "guest";

/** How a guest's import runs: one TMDB fetch at a time, with pauses. */
export const GUEST_PACE: ImportPace = {
  tmdbConcurrency: GUEST_IMPORT_TMDB_CONCURRENCY,
  tmdbPauseMs: GUEST_IMPORT_TMDB_PAUSE_MS,
  batchPauseMs: GUEST_IMPORT_BATCH_PAUSE_MS,
  writePauseMs: GUEST_IMPORT_WRITE_PAUSE_MS,
};

export interface ImportJobState {
  did: string;
  phase: JobPhase;
  summary: ImportCounts | null;
  // "About 6,800 plays. On a Bluesky-hosted account this takes roughly ..."
  estimate: string | null;
  progress: ImportProgress | null;
  result: ImportResult | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
  // What the confirmed import writes ("all", or only the custom lists or
  // only the ratings).
  scope: ImportScope;
  // Phase "ready" only: the plan to run on confirmation, and the tier decided
  // at upload.
  pending: { plan: ImportPlan; tier: JobTier; readyAt: number } | null;
}

/** What survives a restart of a running import: counts only. */
export interface ImportMarker {
  startedAt: number;
  updatedAt: number;
  written: number;
  total: number;
}

const jobs = singleton("__importJobs", () => new Map<string, ImportJobState>());
const markers = singleton("__importMarkers", () => openKeyValueMap<ImportMarker>("import-jobs"));

// Running imports' stop switches (SIGTERM: ./resume.ts stopRunningImports).
const controllers = singleton("__importControllers", () => new Map<string, AbortController>());

/**
 * An import that a build from before durable jobs was running when tvlog last
 * stopped, and has no job in this process: where it got to. Null otherwise.
 */
export function interruptedImport(did: string): ImportMarker | null {
  if (jobs.has(did)) return null;
  const m = markers.get(did);
  return m && typeof m.written === "number" && typeof m.total === "number" ? m : null;
}

function dropMarker(did: string): void {
  try {
    if (markers.get(did)) markers.delete(did);
  } catch {
    // the marker is a courtesy; never fail an import over it
  }
}
const queue = singleton("__importQueue", () => createImportQueue({ guestSlots: GUEST_IMPORT_SLOTS }));

/** Guest imports ahead of this account's queued one (0 = next), or null. */
export function queuePosition(did: string): number | null {
  return queue.position(did);
}

/** Imports in the "importing" phase right now (resource metrics; a count). */
export function importsRunning(): number {
  let n = 0;
  for (const j of jobs.values()) if (j.phase === "importing") n++;
  return n;
}

/**
 * Counts for /api/healthz: guest slots, and durable imports stored (running
 * or waiting to resume; null without the store) and how many of them wait
 * for their account to sign in again.
 */
export function importQueueHealth() {
  const s = queue.stats();
  const stored = withStore((st) => st.totals(), null);
  return {
    guestImportsRunning: s.guestsRunning,
    guestImportsQueued: s.queued,
    importsStored: stored ? stored.jobs : null,
    importsWaitingSignIn: stored ? stored.signin : null,
  };
}

/**
 * The import summary as the API answers it (POST /api/import and its status
 * endpoint). `moviesSkipped` is what the (TV-only) import left out of the
 * export, for "520 movie plays skipped."
 */
export function summaryFields(c: ImportCounts, estimate: string | null, scope: ImportScope = "all") {
  return {
    eventsFound: c.events,
    alreadyPresent: c.watchesSkipped,
    toImport: c.watchesToWrite,
    shows: c.shows,
    watchlistToImport: c.watchlistToCreate,
    moviesSkipped: c.moviesSkipped,
    // The export's custom lists (src/lib/import/importer.ts ListCounts).
    lists: c.lists,
    // The export's show and season ratings (importer.ts RatingCounts); a
    // job stored by a build from before ratings has none.
    ratings: c.ratings ?? emptyRatingCounts(),
    scope,
    estimate,
  };
}

export function getJob(did: string): ImportJobState | undefined {
  const job = jobs.get(did);
  // An unconfirmed preview past its time is dropped with the export it held.
  if (job?.phase === "ready" && job.pending && Date.now() - job.pending.readyAt > READY_TTL_MS) {
    jobs.delete(did);
    return undefined;
  }
  return job;
}

export function isActive(did: string): boolean {
  const j = jobs.get(did);
  if (j && (j.phase === "parsing" || j.phase === "queued" || j.phase === "importing")) return true;
  // Running in another process right now (an old and a new server overlap
  // during a deploy): its lease is live.
  const head = withStore((s) => s.head(did), null);
  return !!head && head.leaseOwner !== null && head.leaseOwner !== leaseOwner() && (head.leaseUntil ?? 0) > Date.now();
}

/** The account's import is running in this process. */
export function runsHere(did: string): boolean {
  const j = jobs.get(did);
  return !!j && (j.phase === "queued" || j.phase === "importing");
}

// Registers a fresh job in the "parsing" phase. The caller must guard with
// isActive() first; there is no await between that check and this call, so no
// second import can slip in for the same DID.
export function beginJob(did: string): ImportJobState {
  const job: ImportJobState = {
    did,
    phase: "parsing",
    summary: null,
    estimate: null,
    progress: null,
    result: null,
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
    scope: "all",
    pending: null,
  };
  jobs.set(did, job);
  // A new upload supersedes an interrupted one (the caller checked isActive,
  // so no process is running the stored job).
  dropMarker(did);
  withStore((s) => s.remove(did), undefined);
  return job;
}

// Drops a job entirely — used when an upload fails validation before the import
// starts, so a bad file doesn't leave a stale "error" job the status endpoint
// would keep reporting.
export function removeJob(did: string): void {
  jobs.delete(did);
}

export function failJob(job: ImportJobState, message: string): void {
  job.phase = "error";
  job.error = message;
  job.finishedAt = Date.now();
}

/**
 * Parks a planned import for the user's confirmation (phase "ready"): the
 * preview reads its summary; startPrepared runs it. Nothing is written yet.
 */
export function prepareJob(
  job: ImportJobState,
  agent: Agent,
  did: string,
  plan: ImportPlan,
  tier: JobTier,
): void {
  job.summary = plan.counts;
  job.estimate = estimateFor(agent, did, plan);
  job.pending = { plan, tier, readyAt: Date.now() };
  job.phase = "ready";
}

/**
 * A preview whose ratings were left out for want of the rating grant
 * (needSignIn), on a request whose sign-in now has it (the account signed
 * in again from the preview's "Sign in again"): plans its ratings again, so
 * the waiting preview shows them and one tap imports them. The parsed
 * export is the one already held; nothing is uploaded again. A no-op
 * otherwise.
 */
export async function refreshPreparedRatings(agent: Agent, did: string): Promise<void> {
  const job = getJob(did);
  const pending = job?.phase === "ready" ? job.pending : null;
  if (!job || !pending || !(pending.plan.counts.ratings?.needSignIn > 0)) return;
  if (!(await sessionCanRate(agent))) return;
  const plan = await replanRatings(agent, did, pending.plan);
  // Started or dropped meanwhile: leave it.
  if (job.pending !== pending) return;
  job.pending = { ...pending, plan };
  job.summary = plan.counts;
  job.estimate = estimateFor(agent, did, plan);
}

/**
 * Starts the account's previewed import with the chosen scope. Answers false
 * when there is none to start (expired, already started, never previewed).
 */
export function startPrepared(agent: Agent, did: string, scope: ImportScope): boolean {
  const job = getJob(did);
  if (!job || job.phase !== "ready" || !job.pending) return false;
  const { plan, tier } = job.pending;
  job.pending = null;
  job.startedAt = Date.now();
  runJobInBackground(job, agent, did, plan, tier, scope);
  return true;
}

/** Drops an unconfirmed preview (and the export it held). */
export function cancelPrepared(did: string): boolean {
  const job = jobs.get(did);
  if (!job || job.phase !== "ready") return false;
  jobs.delete(did);
  return true;
}

// Hands the job to the import queue and returns without awaiting it — the
// request returns immediately with the summary while the import continues
// in-process. A friend's starts now; a guest's may wait ("queued") for the
// guest slot. Progress is folded into the job for the status endpoint to read.
export function runJobInBackground(
  job: ImportJobState,
  agent: Agent,
  did: string,
  plan: ImportPlan,
  tier: JobTier,
  scope: ImportScope = "all",
  resume?: ResumeInfo,
): void {
  // A resumed job keeps the first plan's summary: its totals are the whole
  // import's, not what is left.
  job.summary = resume ? resume.original : plan.counts;
  job.scope = scope;
  job.estimate = estimateFor(agent, did, plan, scope);
  job.phase = "queued";
  if (!resume) {
    // Durable before the first write (the store keeps the lease this process
    // holds). Without a store the import runs in memory only.
    withStore(
      (s) =>
        s.save(
          {
            did,
            tier,
            scope,
            diary: plan.diary,
            exportData: toStoredExport(plan.parsed),
            counts: plan.counts,
            estimate: job.estimate,
            startedAt: job.startedAt,
          },
          leaseOwner(),
          Date.now(),
          LEASE_MS,
        ),
      undefined,
    );
  }
  queue.submit({
    id: did,
    tier,
    run: () => runJob(job, agent, did, plan, tier === "guest" ? GUEST_PACE : undefined, scope, resume),
  });
}

/** A job picked up again after a restart (./resume.ts). */
export interface ResumeInfo {
  // The first plan's counts: the totals shown, and what is already done
  // (the first plan's count minus this plan's).
  original: ImportCounts;
}

/** Registers a resumed job (phase "queued") in this process's registry. */
export function adoptJob(did: string, startedAt: number): ImportJobState {
  const job: ImportJobState = {
    did,
    phase: "queued",
    summary: null,
    estimate: null,
    progress: null,
    result: null,
    error: null,
    startedAt,
    finishedAt: null,
    scope: "all",
    pending: null,
  };
  jobs.set(did, job);
  return job;
}

/**
 * Stops every import running here between writes and writes down where each
 * got to (SIGTERM). Their stored jobs stay for the next process.
 */
export function stopRunningImports(): number {
  let n = 0;
  for (const [did, c] of controllers) {
    c.abort();
    n++;
    const job = jobs.get(did);
    if (job?.progress) withStore((s) => s.checkpoint(did, leaseOwner(), checkpointOf(job.progress!), Date.now()), undefined);
  }
  // Queued ones (a guest waiting for the slot) never start: runJob checks.
  return n;
}

/** What a checkpoint keeps of the progress: counts and the phase. */
export function checkpointOf(p: ImportProgress) {
  return {
    phase: p.phase,
    listItemsDone: p.listItemsDone,
    listItemsTotal: p.listItemsTotal,
    watchesWritten: p.watchesWritten,
    watchesTotal: p.watchesTotal,
    watchlistWritten: p.watchlistWritten,
    watchlistTotal: p.watchlistTotal,
    listsWritten: p.listsWritten,
    listsTotal: p.listsTotal,
    ratingsWritten: p.ratingsWritten,
    ratingsTotal: p.ratingsTotal,
  };
}

/**
 * The up-front duration estimate. Bluesky-hosted accounts, and servers seen
 * reporting limits, get the limited estimate; other servers, unknown.
 */
export function estimateFor(agent: Agent, did: string, plan: ImportPlan, scope: ImportScope = "all"): string {
  const limited = isBlueskyHost(agentHost(agent)) || reportsLimits(did) ? true : null;
  return importEstimateMessage(planPoints(plan, scope), limited);
}

/**
 * Waits before each retry pass of an import that ended with transient
 * failures (writeFailureKind): after each, the job plans again against the
 * account (so whatever did land is skipped, never written twice) and runs
 * what is left. Three retries, then the job ends reporting what is still
 * missing. Mutable for the checks.
 */
export const RETRY_PASS_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000];

/** Sleeps `ms`; throws ImportStoppedError at once if `signal` aborts. */
function stoppableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new ImportStoppedError());
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new ImportStoppedError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function runJob(
  job: ImportJobState,
  agent: Agent,
  did: string,
  plan: ImportPlan,
  pace: ImportPace | undefined,
  scope: ImportScope,
  resume: ResumeInfo | undefined,
): Promise<void> {
  if (isShuttingDown()) return;
  // Plays, shelf items and the watchlist are scope "all" only.
  const history = scope === "all";
  const withLists = scope !== "ratings";
  const withRatings = scope !== "lists";
  // Totals stay the first plan's. A later plan (a resumed job, a retry pass)
  // holds only what is left: what the first plan had on top of it is done.
  // (Counts stored by a build from before ratings have no `ratings`.)
  const first = resume?.original ?? plan.counts;
  const ratingsToCreate = (c: ImportCounts) => c.ratings?.toCreate ?? 0;
  const doneBefore = (c: ImportCounts) => ({
    watches: Math.max(0, first.watchesToWrite - c.watchesToWrite),
    watchlist: Math.max(0, first.watchlistToCreate - c.watchlistToCreate),
    lists: Math.max(0, first.lists.showsToAdd - c.lists.showsToAdd),
    ratings: Math.max(0, ratingsToCreate(first) - ratingsToCreate(c)),
  });
  let done = doneBefore(plan.counts);
  const shown = (p: ImportProgress): ImportProgress => ({
    ...p,
    watchesWritten: done.watches + p.watchesWritten,
    watchesTotal: history ? first.watchesToWrite : 0,
    watchlistWritten: done.watchlist + p.watchlistWritten,
    watchlistTotal: history ? first.watchlistToCreate : 0,
    listsWritten: done.lists + p.listsWritten,
    listsTotal: withLists ? first.lists.showsToAdd : 0,
    ratingsWritten: done.ratings + p.ratingsWritten,
    ratingsTotal: withRatings ? ratingsToCreate(first) : 0,
  });
  job.phase = "importing";
  job.progress = shown({
    phase: history ? "listItems" : withLists ? "lists" : "ratings",
    listItemsDone: 0,
    listItemsTotal: history ? plan.parsed.works.length : 0,
    watchesWritten: 0,
    watchesTotal: 0,
    watchlistWritten: 0,
    watchlistTotal: 0,
    listsWritten: 0,
    listsTotal: 0,
    ratingsWritten: 0,
    ratingsTotal: 0,
    rateLimitedUntil: null,
    pausedReason: null,
  });

  const controller = new AbortController();
  controllers.set(did, controller);
  let checkpointAt = 0;
  const checkpoint = (force = false) => {
    const t = Date.now();
    if (!job.progress || (!force && t - checkpointAt < CHECKPOINT_MS)) return;
    checkpointAt = t;
    const progress = checkpointOf(job.progress);
    withStore((s) => s.checkpoint(did, leaseOwner(), progress, t), undefined);
  };
  checkpoint(true);
  count(resume ? "import.resumed" : "import.started");

  let stopped = false;
  let current = plan;
  // Across passes: lists created, and records written (for the metrics).
  let listsCreated = 0;
  let records = 0;
  let ratingsWritten = 0;
  try {
    for (let pass = 0; ; pass++) {
      const result = await executeImport(agent, did, current, {
        scope,
        pace,
        signal: controller.signal,
        onProgress: (p: ImportProgress) => {
          const pausing = p.rateLimitedUntil !== null && job.progress?.rateLimitedUntil === null;
          job.progress = shown(p);
          checkpoint(pausing);
        },
      });
      listsCreated += result.listsCreated;
      records += result.watchesWritten + result.watchlistWritten + result.listItemsProcessed + result.listsCreated + result.listShowsWritten + result.ratingsWritten;
      ratingsWritten += result.ratingsWritten;
      // Shows added to a Friends / Private list went to its space: the
      // owner's in-memory copy of those homes is read again.
      if (current.listPlans.some((p) => p.dest && p.toAdd.length > 0)) forgetOwnLists(did);
      const delay = RETRY_PASS_DELAYS_MS[pass];
      if (result.failedTransient > 0 && delay !== undefined) {
        // Some writes failed for a reason that may pass: wait, plan again
        // against the account and run what is still missing.
        if (job.progress) job.progress = { ...job.progress, rateLimitedUntil: Date.now() + delay, pausedReason: "server" };
        checkpoint(true);
        count("import.retryPasses");
        await stoppableSleep(delay, controller.signal);
        // The writes this pass made sit behind the caches' backs.
        invalidateWatchIndex(did);
        invalidateListItems(did);
        // A plan that can't be made now (the PDS unreachable) waits for the
        // next pass; past the last one the job fails as before.
        for (;;) {
          try {
            current = await planImport(agent, did, current.parsed, current.diary);
            break;
          } catch (err) {
            if (err instanceof ReauthRequiredError || writeFailureKind(err) === "permanent") throw err;
            const next = RETRY_PASS_DELAYS_MS[++pass];
            if (next === undefined) throw err;
            count("import.retryPasses");
            await stoppableSleep(next, controller.signal);
          }
        }
        done = doneBefore(current.counts);
        continue;
      }
      // What this pass wrote, plus what earlier passes and runs did; what
      // is still missing is reported as counts.
      job.result = {
        ...result,
        watchesWritten: done.watches + result.watchesWritten,
        watchlistWritten: done.watchlist + result.watchlistWritten,
        listShowsWritten: done.lists + result.listShowsWritten,
        ratingsWritten: done.ratings + result.ratingsWritten,
        listsCreated,
        watchesSkipped: first.watchesSkipped,
      };
      job.phase = "done";
      job.finishedAt = Date.now();
      withStore((s) => s.remove(did), undefined);
      count("import.finished");
      count("import.recordsWritten", records);
      count("import.ratingsWritten", ratingsWritten);
      if (result.ratingsNeedSignIn > 0) count("import.ratingsNeedSignIn", result.ratingsNeedSignIn);
      return;
    }
  } catch (err) {
    if (err instanceof ImportStoppedError) {
      // SIGTERM: the stored job stays for the next process.
      stopped = true;
      count("import.stopped");
      return;
    }
    if (err instanceof ReauthRequiredError) {
      // The sign-in can't write lists any more: kept until the account
      // signs in again (./resume.ts resumeOnVisit).
      stopped = true;
      withStore((s) => {
        s.setState(did, "signin", Date.now());
        s.release(did, leaseOwner());
      }, undefined);
      jobs.delete(did);
      return;
    }
    count("import.failed");
    count("import.recordsWritten", records);
    withStore((s) => s.remove(did), undefined);
    failJob(job, err instanceof Error ? err.message : "Import failed");
  } finally {
    // The import wrote diary records and listItems behind the Notes index's
    // and the listItem cache's backs (even a failed run may have written
    // some); drop both so the next read rebuilds.
    controllers.delete(did);
    if (!stopped) dropMarker(did);
    invalidateWatchIndex(did);
    invalidateListItems(did);
  }
}

export type { ImportCounts };
