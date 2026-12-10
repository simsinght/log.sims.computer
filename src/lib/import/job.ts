/**
 * In-memory import-job registry for the web flow. One job per session (keyed by
 * DID) enforces single-flight; the status endpoint reads the live job. State is
 * intentionally not persisted — resumability comes from the importer's
 * idempotency (re-uploading the same zip skips everything already written), so a
 * server restart simply drops the in-flight job and the user re-uploads. Kept on
 * globalThis so Next's dev HMR doesn't spawn a second registry. Consistent with
 * the OAuth/TMDB caches' single-process assumption.
 *
 * Tiers (src/lib/tiers): a friend's import starts at once with the importer's
 * normal pace. A guest's import is "queued" until the one guest slot is free
 * (src/lib/tiers/importQueue.ts), then runs slowly (GUEST_PACE). Queued jobs are
 * in memory too, holding the parsed export; a restart drops them like a
 * running job, and the guest re-uploads.
 *
 * The account's PDS write budget (src/lib/atproto/writeBudget) paces every
 * import on top of the tier's pace: the importer waits, sometimes for hours,
 * rather than run the budget below the reserve kept for interactive logging.
 * The job says so (progress.rateLimitedUntil / pausedReason) and carries an
 * up-front estimate of how long the plan takes.
 *
 * Restarts: a multi-day import can't survive one, because resuming would mean
 * keeping the user's export, which tvlog deliberately holds in memory only.
 * So nothing of the export is stored. Only a marker is (the "import-jobs"
 * store in the data dir, src/lib/durableStore): that an import was running and
 * how many plays of how many were written. After a restart the status
 * endpoint reports the import as interrupted at that count, and re-uploading
 * the same file continues it (the plan skips what is written).
 *
 * Web-only (never strip-typed by the CLI), so ordinary TS is fine here.
 */
import type { Agent } from "@atproto/api";
import type { ImportCounts, ImportPlan, ImportProgress, ImportResult, ImportScope } from "./importer.ts";
import { executeImport, planPoints, type ImportPace } from "./importer.ts";
import { agentHost } from "@/lib/atproto/write";
import { forgetOwnLists } from "@/lib/ownLists";
import { importEstimateMessage, isBlueskyHost, reportsLimits } from "@/lib/atproto/writeBudget";
import { openKeyValueMap, type KeyValueMap } from "@/lib/durableStore";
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
  // What the confirmed import writes ("all", or only the custom lists).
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

const store = globalThis as unknown as {
  __importJobs?: Map<string, ImportJobState>;
  __importQueue?: ReturnType<typeof createImportQueue>;
  __importMarkers?: KeyValueMap<ImportMarker>;
};
const jobs = store.__importJobs ?? (store.__importJobs = new Map());
const markers =
  store.__importMarkers ?? (store.__importMarkers = openKeyValueMap<ImportMarker>("import-jobs"));

// Rewriting the marker file on every progress tick would be wasteful.
const MARKER_EVERY_MS = 15_000;

/**
 * An import that was running when tvlog last stopped and has no job in this
 * process: where it got to. Null otherwise.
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
const queue =
  store.__importQueue ??
  (store.__importQueue = createImportQueue({ guestSlots: GUEST_IMPORT_SLOTS }));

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

/** Counts for /api/healthz. */
export function importQueueHealth() {
  const s = queue.stats();
  return { guestImportsRunning: s.guestsRunning, guestImportsQueued: s.queued };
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
  return (
    !!j && (j.phase === "parsing" || j.phase === "queued" || j.phase === "importing")
  );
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
  // A new upload supersedes an interrupted one.
  dropMarker(did);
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
): void {
  job.summary = plan.counts;
  job.scope = scope;
  job.estimate = estimateFor(agent, did, plan, scope);
  job.phase = "queued";
  queue.submit({
    id: did,
    tier,
    run: () => runJob(job, agent, did, plan, tier === "guest" ? GUEST_PACE : undefined, scope),
  });
}

/**
 * The up-front duration estimate. Bluesky-hosted accounts, and servers seen
 * reporting limits, get the limited estimate; other servers, unknown.
 */
export function estimateFor(agent: Agent, did: string, plan: ImportPlan, scope: ImportScope = "all"): string {
  const limited = isBlueskyHost(agentHost(agent)) || reportsLimits(did) ? true : null;
  return importEstimateMessage(planPoints(plan, scope), limited);
}

function runJob(
  job: ImportJobState,
  agent: Agent,
  did: string,
  plan: ImportPlan,
  pace: ImportPace | undefined,
  scope: ImportScope,
): Promise<void> {
  const listsOnly = scope === "lists";
  job.phase = "importing";
  job.progress = {
    phase: listsOnly ? "lists" : "listItems",
    listItemsDone: 0,
    listItemsTotal: listsOnly ? 0 : plan.parsed.works.length,
    watchesWritten: 0,
    watchesTotal: listsOnly ? 0 : plan.counts.watchesToWrite,
    watchlistWritten: 0,
    watchlistTotal: listsOnly ? 0 : plan.counts.watchlistToCreate,
    listsWritten: 0,
    listsTotal: plan.counts.lists.showsToAdd,
    rateLimitedUntil: null,
    pausedReason: null,
  };

  let markedAt = 0;
  const mark = (force = false) => {
    const t = Date.now();
    if (!force && t - markedAt < MARKER_EVERY_MS) return;
    markedAt = t;
    try {
      markers.set(did, {
        startedAt: job.startedAt,
        updatedAt: t,
        // A lists-only import counts list shows, not plays.
        written: (listsOnly ? job.progress?.listsWritten : job.progress?.watchesWritten) ?? 0,
        total: listsOnly ? plan.counts.lists.showsToAdd : plan.counts.watchesToWrite,
      });
    } catch {
      // never fail an import over the marker
    }
  };
  mark(true);
  count("import.started");

  return executeImport(agent, did, plan, {
    scope,
    pace,
    onProgress: (p: ImportProgress) => {
      const pausing = p.rateLimitedUntil !== null && job.progress?.rateLimitedUntil === null;
      job.progress = p;
      mark(pausing);
    },
  })
    .then((result: ImportResult) => {
      // Shows added to a Friends / Private list went to its space: the
      // owner's in-memory copy of those homes is read again.
      if (plan.listPlans.some((p) => p.dest && p.toAdd.length > 0)) forgetOwnLists(did);
      job.result = result;
      job.phase = "done";
      job.finishedAt = Date.now();
      count("import.finished");
      count(
        "import.recordsWritten",
        result.watchesWritten + result.watchlistWritten + result.listItemsProcessed + result.listsCreated + result.listShowsWritten,
      );
    })
    .catch((err: unknown) => {
      count("import.failed");
      const p = job.progress;
      if (p) count("import.recordsWritten", p.watchesWritten + p.watchlistWritten + p.listItemsDone + p.listsWritten);
      failJob(job, err instanceof Error ? err.message : "Import failed");
    })
    // The import wrote diary records and listItems behind the Notes index's
    // and the listItem cache's backs (even a failed run may have written
    // some); drop both so the next read rebuilds.
    .finally(() => {
      dropMarker(did);
      invalidateWatchIndex(did);
      invalidateListItems(did);
    });
}

export type { ImportCounts };
