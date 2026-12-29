/**
 * The one-shot backfill of Popfeed TV notes and dated logs from every
 * account on the network: Jetstream only carries new events, so this reads
 * what was written before. An explicit operator action only (POST
 * /api/admin/popfeed-backfill on the running server, or
 * scripts/popfeed-backfill.ts against a stopped one's data dir); never on a
 * timer or at boot.
 *
 *  1. Discovery: the relay's com.atproto.sync.listReposByCollection for
 *     each collection (social.popfeed.feed.review / .note / .log).
 *  2. Each repo, unauthenticated: com.atproto.repo.listRecords of the
 *     collections it was listed for, 100 a page, every record through the
 *     same ingest as the live socket (./popfeedIngest.ts: TV only, text or
 *     a day, the denylist). Rows for records the repo no longer has go.
 *  3. Polite: at most `concurrency` repos at once, a pause between a
 *     worker's requests, one DID resolution per repo, failures skipped and
 *     counted (a later run retries them).
 *
 * Resumable: the repo list and how far the walk got are kept in the
 * store's ingest_state (`popfeed.backfill`) after every repo, so a restart
 * continues where it stopped; a finished run is re-run only when asked
 * (`restart`). Counts only in logs and state; never a DID or text.
 *
 * Relative imports only (with .ts): the script loads it under plain Node.
 */
import { count } from "../metrics/counters.ts";
import {
  applyPopfeedRecord,
  hiddenDids,
  type PopfeedIngestStore,
} from "./popfeedIngest.ts";
import { POPFEED_INGEST_COLLECTIONS } from "./popfeedNotes.ts";

export const BACKFILL_STATE_KEY = "popfeed.backfill";

export interface BackfillStore extends PopfeedIngestStore {
  getState(key: string): string | null;
  setState(key: string, value: string): void;
  popfeedRetain(
    did: string,
    collection: string,
    keep: ReadonlySet<string>
  ): number;
  // Runs `fn` in one transaction (the appview store's own); absent: no batching.
  popfeedTx?<T>(fn: () => T): T;
  // Keeps the WAL small between transactions (no long automatic checkpoint mid-walk).
  popfeedCheckpoint?(): void;
}

// Hands the event loop back (pages and timers waiting run first).
const yieldNow = () => new Promise<void>((r) => setImmediate(r));

export interface BackfillDeps {
  store: BackfillStore;
  /** One page of the relay's listReposByCollection. */
  listRepos(
    collection: string,
    cursor: string | undefined
  ): Promise<{ dids: string[]; cursor?: string }>;
  /** One page of a repo's listRecords (resolving its PDS is the dep's job, once per repo). */
  // `extra`: other requests it made for this page (resolving the repo's PDS).
  listRecords(
    did: string,
    collection: string,
    cursor: string | undefined
  ): Promise<{
    records: { uri: string; cid: string; value: unknown }[];
    cursor?: string;
    extra?: number;
  }>;
  log?: (
    msg: string,
    fields?: Record<string, number | string | boolean>
  ) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface BackfillOptions {
  concurrency?: number;
  // Between one worker's requests.
  pauseMs?: number;
  // Stop after this many repos (a test run); the walk resumes from there next time.
  maxRepos?: number;
  restart?: boolean;
  signal?: { aborted: boolean };
}

export interface BackfillTotals {
  repos: number;
  reposDone: number;
  reposFailed: number;
  requests: number;
  pages: number;
  records: number;
  kept: number;
  removed: number;
  ms: number;
}

interface WalkState {
  v: 1;
  startedMs: number;
  // Repo DIDs in walk order, each with the collections it was listed for (bit i = POPFEED_INGEST_COLLECTIONS[i]).
  repos: [string, number][];
  next: number;
  totals: BackfillTotals;
  completedMs?: number;
}

const MAX_PAGES_PER_COLLECTION = 200;
// Records applied per transaction (a listRecords page holds up to 100).
const PAGE_CHUNK = 25;

function emptyTotals(): BackfillTotals {
  return {
    repos: 0,
    reposDone: 0,
    reposFailed: 0,
    requests: 0,
    pages: 0,
    records: 0,
    kept: 0,
    removed: 0,
    ms: 0,
  };
}

// The repo list (written once, at discovery) and the progress (small,
// written after every repo) are kept apart, so saving progress never
// re-serializes the list.
const REPOS_KEY = `${BACKFILL_STATE_KEY}.repos`;
type Progress = Omit<WalkState, "repos"> & { repoCount: number };

function readProgress(store: BackfillStore): Progress | null {
  try {
    const raw = store.getState(BACKFILL_STATE_KEY);
    const s = raw ? (JSON.parse(raw) as Progress) : null;
    return s &&
      s.v === 1 &&
      typeof s.next === "number" &&
      typeof s.repoCount === "number"
      ? s
      : null;
  } catch {
    return null;
  }
}

function readState(store: BackfillStore): WalkState | null {
  const p = readProgress(store);
  if (!p) return null;
  try {
    const repos = JSON.parse(store.getState(REPOS_KEY) ?? "null") as
      [string, number][] | null;
    if (!Array.isArray(repos) || repos.length !== p.repoCount) return null;
    const { repoCount: _n, ...rest } = p;
    void _n;
    return { ...rest, repos };
  } catch {
    return null;
  }
}

function saveProgress(store: BackfillStore, s: WalkState): void {
  const { repos, ...rest } = s;
  store.setState(
    BACKFILL_STATE_KEY,
    JSON.stringify({ ...rest, repoCount: repos.length })
  );
}

/** The stored walk's progress (counts only), or null when none ever ran. */
export function backfillStatus(store: BackfillStore):
  | (BackfillTotals & {
      complete: boolean;
      startedMs: number;
      completedMs: number | null;
    })
  | null {
  const s = readProgress(store);
  if (!s) return null;
  return {
    ...s.totals,
    repos: s.repoCount,
    complete: s.completedMs !== undefined,
    startedMs: s.startedMs,
    completedMs: s.completedMs ?? null,
  };
}

async function discover(
  deps: BackfillDeps,
  totals: BackfillTotals
): Promise<[string, number][]> {
  const bits = new Map<string, number>();
  for (let i = 0; i < POPFEED_INGEST_COLLECTIONS.length; i++) {
    let cursor: string | undefined;
    for (let page = 0; page < 1000; page++) {
      totals.requests++;
      const r = await deps.listRepos(POPFEED_INGEST_COLLECTIONS[i], cursor);
      for (const d of r.dids) bits.set(d, (bits.get(d) ?? 0) | (1 << i));
      if (!r.cursor || r.dids.length === 0) break;
      cursor = r.cursor;
    }
  }
  const hidden = hiddenDids();
  return [...bits.entries()]
    .filter(([d]) => !hidden.has(d))
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** Run (or continue) the walk. Resolves with the totals; throws only if discovery fails. */
export async function runPopfeedBackfill(
  deps: BackfillDeps,
  opts: BackfillOptions = {}
): Promise<BackfillTotals & { complete: boolean }> {
  const now = deps.now ?? Date.now;
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? (() => {});
  const concurrency = Math.max(1, Math.min(opts.concurrency ?? 4, 8));
  const pauseMs = Math.max(0, opts.pauseMs ?? 200);
  const t0 = now();
  let state = opts.restart ? null : readState(deps.store);
  if (state?.completedMs !== undefined) state = null;
  if (!state) {
    const totals = emptyTotals();
    const repos = await discover(deps, totals);
    totals.repos = repos.length;
    state = { v: 1, startedMs: now(), repos, next: 0, totals };
    deps.store.setState(REPOS_KEY, JSON.stringify(repos));
    saveProgress(deps.store, state);
    log("discovered", { repos: repos.length, requests: totals.requests });
  } else {
    log("resuming", { at: state.next, of: state.repos.length });
  }
  const st = state;
  const msBefore = st.totals.ms;
  let budget = opts.maxRepos ?? Infinity;
  // Repos finish out of order: `next` only moves past a contiguous run of finished ones.
  const finished = new Set<number>();
  let cursor = st.next;
  const save = () => {
    while (finished.has(st.next)) finished.delete(st.next++);
    st.totals.ms = msBefore + (now() - t0);
    saveProgress(deps.store, st);
  };

  async function oneRepo(did: string, mask: number): Promise<boolean> {
    for (let i = 0; i < POPFEED_INGEST_COLLECTIONS.length; i++) {
      if (!(mask & (1 << i))) continue;
      const collection = POPFEED_INGEST_COLLECTIONS[i];
      const seen = new Set<string>();
      let page: string | undefined;
      let complete = false;
      for (let n = 0; n < MAX_PAGES_PER_COLLECTION; n++) {
        if (opts.signal?.aborted) return false;
        st.totals.requests++;
        st.totals.pages++;
        count("popfeed.backfillPages");
        const r = await deps.listRecords(did, collection, page);
        st.totals.requests += r.extra ?? 0;
        // A page in small transactions (PAGE_CHUNK records each), the event
        // loop handed back after each: no long synchronous stretch.
        for (let from = 0; from < r.records.length; from += PAGE_CHUNK) {
          const chunk = r.records.slice(from, from + PAGE_CHUNK);
          const applyPage = () => {
            for (const rec of chunk) {
              const parts = rec.uri.split("/");
              // at://<did>/<collection>/<rkey>, and only this repo's.
              if (
                parts.length !== 5 ||
                parts[2] !== did ||
                parts[3] !== collection
              )
                continue;
              const rkey = parts[4];
              seen.add(rkey);
              st.totals.records++;
              const a = applyPopfeedRecord(
                deps.store,
                did,
                collection,
                rkey,
                rec.cid ?? "",
                rec.value ?? null,
                now()
              );
              if (a === "inserted" || a === "updated" || a === "unchanged")
                st.totals.kept++;
              else if (a === "deleted") st.totals.removed++;
            }
          };
          if (deps.store.popfeedTx) deps.store.popfeedTx(applyPage);
          else applyPage();
          deps.store.popfeedCheckpoint?.();
          await yieldNow();
        }
        if (!r.cursor || r.records.length === 0) {
          complete = true;
          break;
        }
        page = r.cursor;
        if (pauseMs) await sleep(pauseMs);
      }
      // What the repo no longer holds goes (only after a full read of the collection).
      if (complete) {
        st.totals.removed += deps.store.popfeedTx
          ? deps.store.popfeedTx(() =>
              deps.store.popfeedRetain(did, collection, seen)
            )
          : deps.store.popfeedRetain(did, collection, seen);
        await yieldNow();
      }
      if (pauseMs) await sleep(pauseMs);
    }
    return true;
  }

  async function worker(): Promise<void> {
    while (cursor < st.repos.length && budget > 0 && !opts.signal?.aborted) {
      const at = cursor++;
      budget--;
      const [did, mask] = st.repos[at];
      let ok = false;
      try {
        ok = await oneRepo(did, mask);
      } catch {
        ok = false;
      }
      if (opts.signal?.aborted) return;
      count("popfeed.backfillRepos");
      if (ok) st.totals.reposDone++;
      else {
        st.totals.reposFailed++;
        count("popfeed.backfillFailures");
      }
      finished.add(at);
      save();
      await yieldNow();
      if ((st.totals.reposDone + st.totals.reposFailed) % 100 === 0) {
        log("progress", {
          done: st.totals.reposDone,
          failed: st.totals.reposFailed,
          of: st.repos.length,
          requests: st.totals.requests,
        });
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  save();
  const complete = st.next >= st.repos.length;
  if (complete) {
    st.completedMs = now();
    saveProgress(deps.store, st);
  }
  log(complete ? "complete" : "paused", {
    done: st.totals.reposDone,
    failed: st.totals.reposFailed,
    of: st.repos.length,
    requests: st.totals.requests,
    kept: st.totals.kept,
    seconds: Math.round(st.totals.ms / 1000),
  });
  return { ...st.totals, repos: st.repos.length, complete };
}
