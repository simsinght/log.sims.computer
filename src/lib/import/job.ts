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
 * Web-only (never strip-typed by the CLI), so ordinary TS is fine here.
 */
import type { Agent } from "@atproto/api";
import type { ImportCounts, ImportPlan, ImportProgress, ImportResult } from "./importer.ts";
import { executeImport, type ImportPace } from "./importer.ts";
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

export type JobPhase = "parsing" | "queued" | "importing" | "done" | "error";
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
  progress: ImportProgress | null;
  result: ImportResult | null;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

const store = globalThis as unknown as {
  __importJobs?: Map<string, ImportJobState>;
  __importQueue?: ReturnType<typeof createImportQueue>;
};
const jobs = store.__importJobs ?? (store.__importJobs = new Map());
const queue =
  store.__importQueue ??
  (store.__importQueue = createImportQueue({ guestSlots: GUEST_IMPORT_SLOTS }));

/** Guest imports ahead of this account's queued one (0 = next), or null. */
export function queuePosition(did: string): number | null {
  return queue.position(did);
}

/** Counts for /api/healthz. */
export function importQueueHealth() {
  const s = queue.stats();
  return { guestImportsRunning: s.guestsRunning, guestImportsQueued: s.queued };
}

export function getJob(did: string): ImportJobState | undefined {
  return jobs.get(did);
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
    progress: null,
    result: null,
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
  };
  jobs.set(did, job);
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
): void {
  job.summary = plan.counts;
  job.phase = "queued";
  queue.submit({
    id: did,
    tier,
    run: () => runJob(job, agent, did, plan, tier === "guest" ? GUEST_PACE : undefined),
  });
}

function runJob(
  job: ImportJobState,
  agent: Agent,
  did: string,
  plan: ImportPlan,
  pace: ImportPace | undefined,
): Promise<void> {
  job.phase = "importing";
  job.progress = {
    phase: "listItems",
    listItemsDone: 0,
    listItemsTotal: plan.parsed.works.length,
    watchesWritten: 0,
    watchesTotal: plan.counts.watchesToWrite,
    watchlistWritten: 0,
    watchlistTotal: plan.counts.watchlistToCreate,
    rateLimitedUntil: null,
  };

  return executeImport(agent, did, plan, {
    pace,
    onProgress: (p: ImportProgress) => {
      job.progress = p;
    },
  })
    .then((result: ImportResult) => {
      job.result = result;
      job.phase = "done";
      job.finishedAt = Date.now();
    })
    .catch((err: unknown) => {
      failJob(job, err instanceof Error ? err.message : "Import failed");
    })
    // The import wrote diary records and listItems behind the Notes index's
    // and the listItem cache's backs (even a failed run may have written
    // some); drop both so the next read rebuilds.
    .finally(() => {
      invalidateWatchIndex(did);
      invalidateListItems(did);
    });
}

export type { ImportCounts };
