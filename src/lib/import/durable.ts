/**
 * This process's handle on the durable import jobs (./jobStore.ts): the open
 * store (null without TVLOG_DATA_DIR, or when the file can't be opened: then
 * imports run in memory only, as before), this process's lease owner id, and
 * the timings. Web-only.
 */
import path from "node:path";
import { randomUUID } from "node:crypto";
import { dataDir } from "@/lib/durableStore";
import { singleton } from "@/lib/singleton";
import { errName } from "@/lib/errors";
import { openImportJobStore, type ImportJobStore } from "./jobStore.ts";

/** A lease outlives its last renewal by this long. */
export const LEASE_MS = 60_000;
/** How often a process renews its leases and looks for jobs to pick up. */
export const SCAN_MS = 15_000;
/**
 * On SIGTERM a lease is cut to this, not dropped: a batch already sent may
 * still land at the PDS after the process is gone, and the next process must
 * plan after it has.
 */
export const STOP_GRACE_MS = 10_000;
/** How often a running job's progress is written down. */
export const CHECKPOINT_MS = 15_000;
/** A job nobody runs (no sign-in to resume with) is dropped after this. */
export const RETENTION_MS = 14 * 24 * 60 * 60 * 1000;
/** A job whose resume failed this many times is dropped. */
export const MAX_RESUMES = 30;

export const FILE_NAME = "import-jobs.sqlite";

const state = singleton("__tvlogImportJobStore", () => ({
  opened: false,
  store: null as ImportJobStore | null,
  owner: `${process.pid}-${randomUUID()}`,
}));

/** The durable job store, or null (memory-only imports). */
export function importJobStore(): ImportJobStore | null {
  if (state.opened) return state.store;
  state.opened = true;
  const dir = dataDir();
  if (!dir) return null;
  try {
    state.store = openImportJobStore(path.join(dir, FILE_NAME));
  } catch (err) {
    console.error("[import] job store unavailable; imports won't survive a restart", { error: errName(err) });
  }
  return state.store;
}

/** This process's lease owner id. */
export function leaseOwner(): string {
  return state.owner;
}

/** Runs `fn` against the store; a store failure never fails an import. */
export function withStore<T>(fn: (s: ImportJobStore) => T, fallback: T): T {
  const s = importJobStore();
  if (!s) return fallback;
  try {
    return fn(s);
  } catch (err) {
    console.warn("[import] job store call failed", { error: errName(err) });
    return fallback;
  }
}
