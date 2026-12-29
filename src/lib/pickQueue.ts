/**
 * One backdrop measurement at a time, process-wide (the show pick,
 * src/lib/showBackdrop.ts, and the season art, src/lib/seasonBackdrop.ts):
 * the work is CPU-heavy (seconds per picture on a slow CPU) and never
 * urgent, so it queues instead of sharing the one CPU N ways. At most
 * MAX_WAITING jobs wait; past that a new one is skipped at once (nothing
 * stored: the page keeps its default and a later view asks again).
 *
 * The queue lives on globalThis (singleton): a second copy of this module in
 * another route bundle must share it, or two measurements could run at once.
 *
 * Telemetry (counts and timings only): `backdrop.jobs` (jobs run),
 * `backdrop.jobMs` (their wall time, TMDB fetches and pauses included); the
 * maths's own main-thread time is counted per step in src/lib/artSimilarity.ts
 * (`backdrop.stepMs`, peak `backdrop.stepMaxMs`).
 */
import { addMsSince, count, msStart } from "@/lib/metrics/counters";
import { singleton } from "@/lib/singleton";

export const MAX_WAITING = 8;

const Q = singleton("__tvlogPickQueue", () => ({ running: false, waiting: [] as (() => void)[] }));

/** Runs `job` when nothing else is measuring; "skipped" when the queue is full. */
export async function runPicker<T>(job: () => Promise<T>): Promise<T | "skipped"> {
  if (Q.running) {
    if (Q.waiting.length >= MAX_WAITING) {
      count("backdrop.skipped");
      return "skipped";
    }
    await new Promise<void>((resolve) => Q.waiting.push(resolve));
  }
  Q.running = true;
  count("backdrop.jobs");
  const t0 = msStart();
  try {
    return await job();
  } finally {
    addMsSince("backdrop.jobMs", t0);
    Q.running = false;
    Q.waiting.shift()?.();
  }
}

/** Counts only, for /api/healthz. */
export function pickQueueHealth(): { running: boolean; waiting: number } {
  return { running: Q.running, waiting: Q.waiting.length };
}
