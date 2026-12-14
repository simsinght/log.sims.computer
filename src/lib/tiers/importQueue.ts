/**
 * Who runs an import now and who waits. Friends' imports start at once and
 * never wait on anything here; guests' imports share `guestSlots` slots across
 * the whole server and queue first-come first-served behind them.
 *
 * In memory: after a restart the durable import jobs (src/lib/import/resume.ts)
 * are submitted again, a guest's queueing for the slot as before.
 *
 * Erasable TS, no imports (Node strip-types).
 */
export type QueueTier = "friend" | "guest";

export interface QueuedRun {
  id: string;
  tier: QueueTier;
  /** The import itself. Its promise settling frees the slot. */
  run: () => Promise<unknown>;
}

export function createImportQueue(opts: { guestSlots: number }) {
  const waiting: QueuedRun[] = [];
  let guestsRunning = 0;
  let friendsRunning = 0;

  function start(r: QueuedRun): void {
    if (r.tier === "guest") guestsRunning++;
    else friendsRunning++;
    let p: Promise<unknown>;
    try {
      p = Promise.resolve(r.run());
    } catch (err) {
      p = Promise.reject(err);
    }
    void p
      .catch(() => {
        // the run reports its own failure; the slot is freed either way
      })
      .finally(() => {
        if (r.tier === "guest") {
          guestsRunning--;
          pump();
        } else {
          friendsRunning--;
        }
      });
  }

  function pump(): void {
    while (guestsRunning < opts.guestSlots && waiting.length > 0) {
      start(waiting.shift() as QueuedRun);
    }
  }

  return {
    /** Starts the run now ("started") or queues it ("queued"). */
    submit(r: QueuedRun): "started" | "queued" {
      if (r.tier === "friend" || guestsRunning < opts.guestSlots) {
        start(r);
        return "started";
      }
      waiting.push(r);
      return "queued";
    },
    /** Imports ahead of `id` in the queue (0 = next), or null when not queued. */
    position(id: string): number | null {
      const i = waiting.findIndex((r) => r.id === id);
      return i < 0 ? null : i;
    },
    /** Drops a queued run that hasn't started. */
    cancel(id: string): boolean {
      const i = waiting.findIndex((r) => r.id === id);
      if (i < 0) return false;
      waiting.splice(i, 1);
      return true;
    },
    stats() {
      return { guestsRunning, friendsRunning, queued: waiting.length };
    },
  };
}
