/**
 * The operator's Popfeed backfill inside the running server (POST
 * /api/admin/popfeed-backfill): the same SQLite connection as everything
 * else, one run at a time, in the server's root context (never inside the
 * request that started it), resumable across restarts (./popfeedBackfill.ts
 * keeps its place in the store). Counts only in logs.
 */
import { getStore } from "@/lib/appview/service";
import { popfeedBackfillReads, warmProfiles } from "@/lib/friends/server";
import { inRoot } from "@/lib/rootContext";
import { singleton } from "@/lib/singleton";
import { popfeedReadOn } from "@/lib/sources/read";
import { backfillStatus, runPopfeedBackfill, type BackfillTotals } from "./popfeedBackfill";

const S = singleton<{
  running: Promise<unknown> | null;
  signal: { aborted: boolean } | null;
  last: (BackfillTotals & { complete: boolean }) | null;
  error: string | null;
}>("__tvlogPopfeedBackfill", () => ({ running: null, signal: null, last: null, error: null }));

/** Stop a running walk: it finishes the page in hand and keeps its place (the next POST continues). */
export function stopPopfeedBackfill(): boolean {
  if (!S.running || !S.signal) return false;
  S.signal.aborted = true;
  return true;
}

export type BackfillStart = "started" | "running" | "off";

/** Start (or continue) the walk unless one is running. */
export function startPopfeedBackfill(opts: { restart?: boolean; maxRepos?: number } = {}): BackfillStart {
  const store = getStore();
  if (!store || !popfeedReadOn()) return "off";
  if (S.running) return "running";
  const reads = popfeedBackfillReads();
  S.error = null;
  const signal = (S.signal = { aborted: false });
  S.running = inRoot(async () => {
    try {
      S.last = await runPopfeedBackfill(
        {
          store,
          listRepos: reads.listRepos,
          listRecords: reads.listRecords,
          log: (m, f) => console.info(`[popfeed] backfill ${m}`, f ?? ""),
        },
        { concurrency: 4, pauseMs: 200, ...opts, signal },
      );
      // Names and avatars of the notes' authors, in the background.
      try {
        const authors = new Set(store.popfeedNoteAuthors());
        warmProfiles([...authors]);
      } catch {
        // shown with what is known
      }
    } catch (err) {
      S.error = (err as { name?: string })?.name ?? "Error";
      console.error("[popfeed] backfill failed", { error: S.error });
    } finally {
      S.running = null;
      S.signal = null;
    }
  });
  return "started";
}

/** Counts only: the stored walk, whether one is running, the index's totals. */
export function popfeedBackfillState() {
  const store = getStore();
  if (!store) return { enabled: false as const };
  return {
    enabled: popfeedReadOn(),
    running: S.running !== null,
    error: S.error,
    walk: backfillStatus(store),
    index: store.popfeedCounts(),
  };
}
