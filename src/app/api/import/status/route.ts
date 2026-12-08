import { NextResponse } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getJob, interruptedImport, queuePosition, summaryFields } from "@/lib/import/job";

export const runtime = "nodejs";

export async function GET() {
  const agent = await getAuthedAgent();
  if (!agent || !agent.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const job = getJob(agent.did);
  if (!job) {
    // An import that was running when tvlog restarted (only counts survive;
    // see src/lib/import/job.ts): the user re-uploads to continue.
    const stopped = interruptedImport(agent.did);
    if (stopped) {
      return NextResponse.json({
        phase: "interrupted",
        interrupted: { written: stopped.written, total: stopped.total },
        summary: null,
        progress: null,
        result: null,
        error: null,
      });
    }
    return NextResponse.json({ phase: "idle" });
  }

  return NextResponse.json({
    phase: job.phase,
    // Guest imports waiting for the guest slot: how many are ahead (0 = next).
    queuePosition: job.phase === "queued" ? queuePosition(agent.did) : null,
    summary: job.summary ? summaryFields(job.summary, job.estimate, job.scope) : null,
    progress: job.progress
      ? {
          subPhase: job.progress.phase,
          listItemsDone: job.progress.listItemsDone,
          listItemsTotal: job.progress.listItemsTotal,
          watchesWritten: job.progress.watchesWritten,
          watchesTotal: job.progress.watchesTotal,
          watchlistWritten: job.progress.watchlistWritten,
          watchlistTotal: job.progress.watchlistTotal,
          listsWritten: job.progress.listsWritten,
          listsTotal: job.progress.listsTotal,
          rateLimitedUntil: job.progress.rateLimitedUntil,
          pausedReason: job.progress.pausedReason,
        }
      : null,
    result: job.result
      ? {
          watchesWritten: job.result.watchesWritten,
          watchlistWritten: job.result.watchlistWritten,
          watchesSkipped: job.result.watchesSkipped,
          listsCreated: job.result.listsCreated,
          listShowsWritten: job.result.listShowsWritten,
          failures: job.result.failures,
        }
      : null,
    error: job.error,
  });
}
