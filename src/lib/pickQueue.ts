/**
 * One backdrop measurement at a time, process-wide (the show pick,
 * src/lib/showBackdrop.ts, and the season art, src/lib/seasonBackdrop.ts):
 * the work is CPU-heavy (seconds per picture on a slow CPU) and never
 * urgent, so it queues instead of sharing the one CPU N ways. At most
 * MAX_WAITING jobs wait; past that a new one is skipped at once (nothing
 * stored: the page keeps its default and a later view asks again).
 */
import { count } from "@/lib/metrics/counters";

export const MAX_WAITING = 8;

let running = false;
const waiting: (() => void)[] = [];

/** Runs `job` when nothing else is measuring; "skipped" when the queue is full. */
export async function runPicker<T>(job: () => Promise<T>): Promise<T | "skipped"> {
  if (running) {
    if (waiting.length >= MAX_WAITING) {
      count("backdrop.skipped");
      return "skipped";
    }
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  running = true;
  try {
    return await job();
  } finally {
    running = false;
    waiting.shift()?.();
  }
}

/** Counts only, for /api/healthz. */
export function pickQueueHealth(): { running: boolean; waiting: number } {
  return { running, waiting: waiting.length };
}
