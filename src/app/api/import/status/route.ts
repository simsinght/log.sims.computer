import { NextResponse } from "next/server";
import { withAuth } from "@/lib/route";
import { getJob, interruptedImport, queuePosition, refreshPreparedRatings, summaryFields } from "@/lib/import/job";
import { resumeOnVisit, storedImportStatus } from "@/lib/import/resume";

export const runtime = "nodejs";

export const GET = withAuth(async (agent) => {
  // A waiting preview that left its ratings out for want of the rating
  // grant: planned again now that this sign-in may have it.
  await refreshPreparedRatings(agent, agent.did).catch(() => {});
  const job = getJob(agent.did);
  if (!job) {
    // A stored import not running here (src/lib/import/resume.ts): about to
    // resume, waiting for a sign-in, or running in another process during a
    // deploy. Resume it with this request's sign-in (not awaited: it plans
    // first) and show where it got to.
    const stored = storedImportStatus(agent.did);
    if (stored) {
      void resumeOnVisit(agent.did, agent);
      const p = stored.progress ?? {};
      const n = (v: unknown) => (typeof v === "number" ? v : 0);
      const written = n(p.watchesWritten);
      const total = n(p.watchesTotal) || (stored.counts?.watchesToWrite ?? 0);
      if (stored.waitingForSignIn) {
        return NextResponse.json({
          phase: "interrupted",
          interrupted: { written, total, signIn: true },
          summary: null,
          progress: null,
          result: null,
          error: null,
        });
      }
      return NextResponse.json({
        phase: "importing",
        resuming: true,
        queuePosition: null,
        summary: stored.counts ? summaryFields(stored.counts, stored.estimate, stored.scope) : null,
        progress: {
          subPhase: typeof p.phase === "string" ? p.phase : "listItems",
          listItemsDone: n(p.listItemsDone),
          listItemsTotal: n(p.listItemsTotal),
          watchesWritten: written,
          watchesTotal: total,
          watchlistWritten: n(p.watchlistWritten),
          watchlistTotal: n(p.watchlistTotal),
          listsWritten: n(p.listsWritten),
          listsTotal: n(p.listsTotal),
          ratingsWritten: n(p.ratingsWritten),
          ratingsTotal: n(p.ratingsTotal),
          rateLimitedUntil: null,
          pausedReason: null,
        },
        result: null,
        error: null,
      });
    }
    // An import a build from before durable jobs was running when tvlog
    // restarted (only counts survive): the user re-uploads to continue.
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
          ratingsWritten: job.progress.ratingsWritten,
          ratingsTotal: job.progress.ratingsTotal,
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
          // Ratings created, and ratings left out because the sign-in
          // can't write ratings (a token from before ratings existed).
          ratingsWritten: job.result.ratingsWritten,
          ratingsNeedSignIn: job.result.ratingsNeedSignIn,
          failures: job.result.failures,
          // Not written, as counts: refused by the server (permanent), still
          // failing after the retries (transient), and plays left out
          // because their show's item couldn't be written.
          failedPermanent: job.result.failedPermanent,
          failedTransient: job.result.failedTransient,
          missingSubject: job.result.missingSubject,
        }
      : null,
    error: job.error,
  });
});
