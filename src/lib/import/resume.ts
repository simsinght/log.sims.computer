/**
 * Durable imports picked up again (./jobStore.ts, ./durable.ts).
 *
 * At server start, and every SCAN_MS after, this process renews the leases it
 * holds, drops jobs idle past RETENTION_MS, and resumes every stored job that
 * no live process holds: it takes the lease, gets an agent from the account's
 * stored sign-in (src/lib/atproto/agentForDid.ts), plans the stored export
 * again against what the account holds now (so whatever an earlier run wrote,
 * including a write that landed just before a kill, is skipped) and runs the
 * rest with the job's tier and scope. Progress counts on from the first
 * plan's totals (src/lib/import/job.ts runJob).
 *
 * Without a usable sign-in (none stored, or one that can't write lists any
 * more) the job waits in state "signin" and resumes at the account's next
 * signed-in request (./visit.ts, from src/lib/atproto/agent.ts) or status
 * read. A resume that fails otherwise (the PDS unreachable) is retried with
 * a backoff; after MAX_RESUMES failed attempts the job is dropped.
 *
 * On SIGTERM (src/lib/shutdown.ts) running imports stop before their next
 * write, their progress is written down, and their leases are cut to end
 * STOP_GRACE_MS later, so a write already sent lands before the next process
 * plans.
 *
 * Logs carry counts and error names only.
 */
import type { Agent } from "@atproto/api";
import { agentForDid } from "@/lib/atproto/agentForDid";
import { sessionCanWriteLists } from "@/lib/atproto/listCopy";
import type { WriteDestination } from "@/lib/atproto/write";
import { isShuttingDown, onShutdown } from "@/lib/shutdown";
import { inRoot } from "@/lib/rootContext";
import { singleton } from "@/lib/singleton";
import { errName } from "@/lib/errors";
import { count } from "@/lib/metrics/counters";
import { importNeedsListGrant, type ImportCounts } from "./importer.ts";
import { fromStoredExport } from "./storedExport.ts";
import { planImport } from "./planServer.ts";
import { adoptJob, runJobInBackground, runsHere, stopRunningImports } from "./job.ts";
import type { StoredJobHead } from "./jobStore.ts";
import {
  LEASE_MS,
  MAX_RESUMES,
  RETENTION_MS,
  SCAN_MS,
  STOP_GRACE_MS,
  importJobStore,
  leaseOwner,
  withStore,
} from "./durable.ts";
import { setImportVisitHook } from "./visit.ts";

const S = singleton("__tvlogImportResume", () => ({
  started: false,
  // Resumes in flight here (claimed, planning).
  starting: new Set<string>(),
  // Stored jobs not running here, as of the last scan (the visit hook's check).
  pending: new Set<string>(),
  timer: null as ReturnType<typeof setInterval> | null,
}));

/** Starts the resume loop (src/instrumentation.ts). A no-op without the store. */
export function startImportResume(): void {
  if (S.started) return;
  S.started = true;
  if (!importJobStore()) return;
  onShutdown(() => {
    const stopped = stopRunningImports();
    const cut = withStore((s) => s.cutLeases(leaseOwner(), Date.now() + STOP_GRACE_MS), 0);
    if (S.timer) clearInterval(S.timer);
    if (stopped || cut) console.log("[import] stopping for shutdown", { running: stopped, leases: cut });
  });
  setImportVisitHook((did, agent) => {
    if (S.pending.has(did)) void resumeOnVisit(did, agent);
  });
  void scan();
  S.timer = setInterval(() => void scan(), SCAN_MS);
  S.timer.unref?.();
}

function liveElsewhere(h: StoredJobHead, now: number): boolean {
  return h.leaseOwner !== null && h.leaseOwner !== leaseOwner() && (h.leaseUntil ?? 0) > now;
}

/** One pass: renew, prune, resume what nobody runs. Exported for checks. */
export async function scan(): Promise<void> {
  if (isShuttingDown()) return;
  const now = Date.now();
  withStore((s) => s.renew(leaseOwner(), now, LEASE_MS), 0);
  const pruned = withStore((s) => s.pruneIdleBefore(now - RETENTION_MS, now), 0);
  if (pruned) console.log("[import] dropped stored imports idle past retention", { jobs: pruned });
  const heads = withStore((s) => s.heads(), [] as StoredJobHead[]);
  const pending = new Set<string>();
  const toResume: string[] = [];
  for (const h of heads) {
    if (runsHere(h.did) || S.starting.has(h.did)) continue;
    pending.add(h.did);
    if (h.state === "signin" || h.notBefore > now || liveElsewhere(h, now)) continue;
    toResume.push(h.did);
  }
  S.pending = pending;
  // One at a time: each plans against its PDS first.
  for (const did of toResume) await resumeJob(did, null);
}

/**
 * A signed-in request from an account whose stored import isn't running:
 * resume it with this request's agent (a job waiting for a sign-in, or one
 * the scan hasn't reached yet). Answers whether it started.
 */
export async function resumeOnVisit(did: string, agent: Agent): Promise<boolean> {
  if (isShuttingDown() || runsHere(did) || S.starting.has(did)) return false;
  const h = withStore((s) => s.head(did), null);
  if (!h || liveElsewhere(h, Date.now()) || (h.state === "run" && h.notBefore > Date.now())) return false;
  return inRoot(() => resumeJob(did, agent));
}

/** What the status endpoint says of a stored job not running here, or null. */
export function storedImportStatus(did: string) {
  const h = withStore((s) => s.head(did), null);
  if (!h) return null;
  const c = h.counts as ImportCounts | null;
  return {
    waitingForSignIn: h.state === "signin",
    progress: h.progress as Record<string, unknown> | null,
    counts: c,
    estimate: h.estimate,
    scope: h.scope,
    startedAt: h.startedAt,
  };
}

function backoffMs(resumes: number): number {
  return Math.min(30 * 60_000, 60_000 * 2 ** Math.max(0, resumes - 1));
}

async function resumeJob(did: string, given: Agent | null): Promise<boolean> {
  if (isShuttingDown() || S.starting.has(did) || runsHere(did)) return false;
  const store = importJobStore();
  if (!store) return false;
  S.starting.add(did);
  const owner = leaseOwner();
  try {
    if (!withStore((s) => s.claim(did, owner, Date.now(), LEASE_MS), false)) return false;
    const h = store.head(did);
    const parsed = h ? fromStoredExport(store.exportOf(did)) : null;
    if (!h || !parsed || !h.counts) {
      withStore((s) => s.remove(did), undefined);
      count("import.failed");
      console.warn("[import] stored import unreadable; dropped");
      return false;
    }
    if (h.resumes >= MAX_RESUMES) {
      withStore((s) => s.remove(did), undefined);
      count("import.failed");
      console.warn("[import] stored import failed to resume too often; dropped", { failures: h.resumes });
      return false;
    }
    const agent = given && given.did === did ? given : await agentForDid(did);
    // The lists grant only when the run writes more than ratings (importWork).
    if (!agent || (importNeedsListGrant(h.scope, h.counts) && !(await sessionCanWriteLists(agent)))) {
      // Waits for the account's next visit with a sign-in that can write.
      withStore((s) => {
        s.setState(did, "signin", Date.now());
        s.release(did, owner);
      }, undefined);
      S.pending.add(did);
      return false;
    }
    if (isShuttingDown()) {
      withStore((s) => s.release(did, owner), undefined);
      return false;
    }
    const plan = await planImport(agent, did, parsed, h.diary as WriteDestination);
    if (isShuttingDown()) {
      withStore((s) => s.release(did, owner), undefined);
      return false;
    }
    if (h.state !== "run") withStore((s) => s.setState(did, "run", Date.now()), undefined);
    const job = adoptJob(did, h.startedAt);
    runJobInBackground(job, agent, did, plan, h.tier, h.scope, { original: h.counts as ImportCounts });
    S.pending.delete(did);
    console.log("[import] resumed a stored import", { tier: h.tier });
    return true;
  } catch (err) {
    // Failed attempts (the PDS unreachable, say) back off and count toward
    // MAX_RESUMES; a job that resumes never uses any up.
    const failures = withStore((s) => s.bumpResumes(did), 1);
    withStore((s) => s.release(did, owner, Date.now() + backoffMs(failures)), undefined);
    console.warn("[import] resume failed; will retry", { error: errName(err), failures });
    return false;
  } finally {
    S.starting.delete(did);
  }
}
