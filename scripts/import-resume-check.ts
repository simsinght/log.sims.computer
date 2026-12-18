/**
 * Offline checks for durable, resumable imports (src/lib/import/{jobStore,
 * storedExport,durable,job,resume}.ts):
 *
 *  - the store: a job round-trips (its export too, minus nothing the import
 *    needs), the lease admits one process at a time (claimed only when free,
 *    expired or cut), cutLeases on SIGTERM, idle jobs pruned, counts only;
 *  - resume from where it got to: an import stopped mid-way (a batch written
 *    at the PDS, the checkpoint NOT yet updated: the kill between write and
 *    checkpoint) is picked up by "the next process" (a new lease owner, an
 *    empty registry), planned again and finished with every play exactly
 *    once; its progress counts on from the first plan's totals;
 *  - cleanup: the stored job is deleted when the import finishes, and one
 *    nobody resumes is dropped after the retention period;
 *  - no sign-in: a job whose account has no stored session waits (state
 *    "signin", the status says so) and resumes at the account's next visit;
 *  - retry passes: a pass that ends with transient write failures (lost,
 *    or landed with no answer) waits, plans again against the account and
 *    writes only what is missing, never twice; a refused write (permanent)
 *    is not retried and is reported as a count; retries are bounded;
 *  - a failed resume backs off and keeps the job; SIGTERM stops a running
 *    import between writes and keeps it for the next process;
 *  - ratings: a job stored by a build from before ratings (no ratings in
 *    its export or counts) still resumes; a ratings batch that landed
 *    without an answer is skipped by the retry pass (no duplicate); a
 *    "ratings" scope job is stored with its scope and writes only ratings.
 *
 * No network, no accounts: the PDS is in memory, TMDB fetches fail fast.
 * Run: node scripts/import-resume-check.ts (Node >= 22.18).
 */
import "./app-loader.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Agent } from "@atproto/api";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

// A private data dir for the job store (app-loader unset it).
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tvlog-resume-check-"));
process.env.TVLOG_DATA_DIR = dir;
// TMDB is never reached: display fields are optional for the import.
globalThis.fetch = (async () => {
  throw new Error("offline");
}) as typeof fetch;

const { openImportJobStore } = await import("../src/lib/import/jobStore.ts");
const { toStoredExport, fromStoredExport } = await import("../src/lib/import/storedExport.ts");
const { parseExport } = await import("../src/lib/import/parse.ts");
const { WATCH_COLLECTION, watchKeys } = await import("../src/lib/import/records.ts");
const { computePlan } = await import("../src/lib/import/importer.ts");
const { resetBudgets } = await import("../src/lib/atproto/writeBudget.ts");
const durable = await import("../src/lib/import/durable.ts");
const job = await import("../src/lib/import/job.ts");
const resume = await import("../src/lib/import/resume.ts");
const counters = await import("../src/lib/metrics/counters.ts");
const { RATING_COLLECTION } = await import("../src/lib/ratings.ts");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 20_000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (cond()) return true;
    await sleep(20);
  }
  return cond();
}

// --- an export: 450 plays of 3 shows (three diary batches of up to 200) ---
const history: Record<string, unknown>[] = [];
for (let i = 0; i < 450; i++) {
  const show = [1396, 1399, 66732][i % 3];
  history.push({
    watched_at: new Date(Date.UTC(2024, 0, 1) + i * 3_600_000).toISOString(),
    type: "episode",
    episode: { ids: { tmdb: 50_000 + i }, season: 1 + Math.floor(i / 30), number: 1 + (i % 30) },
    show: { ids: { tmdb: show }, title: `zz-import-test show ${show}` },
  });
}
// Two undated plays of one episode: two plays, numbered by occurrence.
history.push({ type: "episode", episode: { ids: { tmdb: 1 }, season: 9, number: 9 }, show: { ids: { tmdb: 1396 }, title: "zz-import-test show 1396" } });
history.push({ type: "episode", episode: { ids: { tmdb: 1 }, season: 9, number: 9 }, show: { ids: { tmdb: 1396 }, title: "zz-import-test show 1396" } });
// A movie: counted, never written.
history.push({ watched_at: "2024-05-01T20:00:00.000Z", type: "movie", movie: { ids: { tmdb: 603 }, title: "zz-import-test movie" } });
const source = { listEntries: () => ["watched-history-1.json"], read: () => JSON.stringify(history) };
const parsed = parseExport(source, source.listEntries());
const PLAYS = 452;

console.log("stored export");
{
  const stored = JSON.parse(JSON.stringify(toStoredExport(parsed)));
  const back = fromStoredExport(stored)!;
  check("plays, groups and rewatch flags come back the same", back !== null &&
    JSON.stringify(back.events) === JSON.stringify(parsed.events) &&
    JSON.stringify(back.rewatchFlags) === JSON.stringify(parsed.rewatchFlags) &&
    JSON.stringify(back.works.map((w) => [w.key, w.title, [...w.episodes.entries()]])) ===
      JSON.stringify(parsed.works.map((w) => [w.key, w.title, [...w.episodes.entries()]])));
  check("movies stay out (only their count)", back.events.length === PLAYS && back.moviesSkipped.plays === 1);
  check("not an export -> null", fromStoredExport({ v: 2 }) === null && fromStoredExport({ v: 1, events: [{}] }) === null);
}

console.log("job store: lease");
{
  const s = openImportJobStore(":memory:");
  const now = 1_000_000;
  s.save({ did: "did:plc:a", tier: "friend", scope: "all", diary: { kind: "publicRepo" }, exportData: { v: 1, events: [] }, counts: { watchesToWrite: 3 }, estimate: null, startedAt: now }, "A", now, 60_000);
  check("saved, leased to its writer", s.head("did:plc:a")?.leaseOwner === "A" && s.claim("did:plc:a", "A", now, 60_000));
  check("another process can't take a live lease", !s.claim("did:plc:a", "B", now + 1000, 60_000));
  check("...it can once the lease expired", s.claim("did:plc:a", "B", now + 61_000, 60_000) && s.head("did:plc:a")?.leaseOwner === "B");
  s.renew("B", now + 100_000, 60_000);
  check("renewed", s.head("did:plc:a")?.leaseUntil === now + 160_000);
  check("cutLeases ends it early", s.cutLeases("B", now + 110_000) === 1 && s.head("did:plc:a")?.leaseUntil === now + 110_000);
  check("not before the cut ends", !s.claim("did:plc:a", "C", now + 105_000, 60_000) && s.claim("did:plc:a", "C", now + 111_000, 60_000));
  check("the export round-trips", JSON.stringify(s.exportOf("did:plc:a")) === JSON.stringify({ v: 1, events: [] }));
  check("totals are counts only", JSON.stringify(Object.keys(s.totals())) === JSON.stringify(["jobs", "signin", "bytes"]));
  s.cutLeases("C", now + 111_000);
  check("a held job is not pruned", s.pruneIdleBefore(now + 200_000, now + 111_000 - 1) === 0);
  check("an idle one nobody holds is", s.pruneIdleBefore(now + 200_000, now + 200_000) === 1 && s.heads().length === 0);
  s.close();
}

// --- an in-memory PDS -------------------------------------------------------
const headers = {
  "ratelimit-limit": "5000",
  "ratelimit-remaining": "4000",
  "ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600),
  "ratelimit-policy": "5000;w=3600",
};
class Pds {
  did: string;
  constructor(did: string) {
    this.did = did;
  }
  data = new Map<string, Map<string, Record<string, unknown>>>();
  seq = 0;
  batches = 0;
  failReads = false;
  // A fault for the nth ratings batch.
  ratingFault: ((n: number) => "land-then-fail" | null) | null = null;
  ratingBatches = 0;
  // Called after each diary batch lands, before the importer hears back.
  afterBatch: ((n: number) => void) | null = null;
  // A fault for the nth diary batch: lost, landed but unanswered, refused.
  fault: ((n: number, values: Record<string, unknown>[]) => "fail" | "land-then-fail" | "refuse" | null) | null = null;
  coll(c: string) {
    let m = this.data.get(c);
    if (!m) this.data.set(c, (m = new Map()));
    return m;
  }
  uri(c: string, rkey: string) {
    return `at://${this.did}/${c}/${rkey}`;
  }
  get agent(): Agent {
    const self = this;
    return {
      did: self.did,
      pdsUrl: new URL("https://pds.example"),
      com: {
        atproto: {
          repo: {
            listRecords: async (p: { collection: string }) => {
              if (self.failReads) throw new Error("pds unreachable");
              return {
                data: {
                  records: [...self.coll(p.collection).entries()].map(([rkey, value]) => ({ uri: self.uri(p.collection, rkey), cid: "c", value })),
                },
              };
            },
            createRecord: async (p: { collection: string; rkey?: string; record: Record<string, unknown> }) => {
              const rkey = p.rkey ?? `3n${String(++self.seq).padStart(6, "0")}`;
              if (self.coll(p.collection).has(rkey)) throw new Error("record already exists");
              self.coll(p.collection).set(rkey, p.record);
              return { data: { uri: self.uri(p.collection, rkey), cid: `c${self.seq}` }, headers };
            },
            putRecord: async (p: { collection: string; rkey: string; record: Record<string, unknown> }) => {
              self.coll(p.collection).set(p.rkey, p.record);
              return { data: { uri: self.uri(p.collection, p.rkey), cid: `c${++self.seq}` }, headers };
            },
            applyWrites: async (p: { writes: { collection: string; rkey?: string; value?: Record<string, unknown> }[] }) => {
              const diary = p.writes.some((w) => w.collection === WATCH_COLLECTION);
              const ratingFault = p.writes.some((w) => w.collection === RATING_COLLECTION) ? self.ratingFault?.(++self.ratingBatches) ?? null : null;
              for (const w of p.writes) {
                if (w.rkey && self.coll(w.collection).has(w.rkey)) throw Object.assign(new Error("record already exists"), { status: 400, error: "InvalidRequest" });
              }
              const fault = diary ? self.fault?.(self.batches + 1, p.writes.map((w) => w.value ?? {})) ?? null : null;
              if (fault === "fail" || fault === "refuse") {
                if (diary) self.batches++;
                throw fault === "refuse"
                  ? Object.assign(new Error("Invalid record"), { status: 400, error: "InvalidRecord" })
                  : Object.assign(new Error("fetch failed"), { name: "TypeError" });
              }
              const results = p.writes.map((w) => {
                const rkey = w.rkey ?? `3w${String(++self.seq).padStart(6, "0")}`;
                self.coll(w.collection).set(rkey, w.value ?? {});
                return { uri: self.uri(w.collection, rkey), cid: "c" };
              });
              // Diary batches only (the list copy writes the shelves in one too).
              if (p.writes.some((w) => w.collection === WATCH_COLLECTION)) {
                self.batches++;
                self.afterBatch?.(self.batches);
              }
              // The batch landed, but the answer never arrived (a timeout).
              if (fault === "land-then-fail" || ratingFault === "land-then-fail") throw Object.assign(new Error("Upstream timed out"), { status: 504 });
              return { data: { results }, headers };
            },
          },
        },
      },
    } as unknown as Agent;
  }
}
const logs = (pds: Pds) => [...pds.coll(WATCH_COLLECTION).values()];
const distinctKeys = (pds: Pds) => new Set(watchKeys(logs(pds))).size;

// "The next process": a new lease owner and an empty job registry; the
// stored jobs and the PDS stay.
function nextProcess(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  (g.__tvlogImportJobStore as { owner: string }).owner = `next-${Math.random()}`;
  (g.__importJobs as Map<string, unknown>).clear();
  (g.__importControllers as Map<string, unknown>).clear();
}
const store = () => durable.importJobStore()!;
// The stopped run has settled (it stops at its next write, after a pause).
const settled = (did: string) =>
  until(() => !(globalThis as unknown as { __importControllers: Map<string, unknown> }).__importControllers.has(did));

console.log("resume after a kill between a write and its checkpoint");
{
  const DID = "did:plc:zzimporttest1";
  const pds = new Pds(DID);
  resetBudgets();
  const plan = await computePlan(pds.agent, DID, parsed);
  check("plan: every play", plan.counts.watchesToWrite === PLAYS, plan.counts.watchesToWrite);
  // The second batch lands, then the process dies before hearing back: its
  // progress (and the checkpoint) still says one batch.
  pds.afterBatch = (n) => {
    if (n === 2) job.stopRunningImports();
  };
  const j = job.beginJob(DID);
  job.runJobInBackground(j, pds.agent, DID, plan, "friend", "all");
  check("stored before the first write", store().head(DID)?.state === "run" && store().head(DID)?.leaseOwner === durable.leaseOwner());
  await until(() => !job.runsHere(DID) || pds.batches >= 2);
  await settled(DID);
  const writtenAtKill = logs(pds).length;
  const cp = store().head(DID)?.progress as { watchesWritten: number } | null;
  check("killed mid-way: two batches at the PDS", writtenAtKill === 400, writtenAtKill);
  check("the checkpoint is behind the PDS (one batch)", cp?.watchesWritten === 200, cp);
  check("the stored job stays (not cleaned up)", store().head(DID) !== null);
  pds.afterBatch = null;

  // The old process's lease was cut (as SIGTERM does); the next one resumes.
  store().cutLeases(durable.leaseOwner(), Date.now());
  nextProcess();
  const st = resume.storedImportStatus(DID);
  check("status after the restart: the stored progress", st?.waitingForSignIn === false && (st.progress as { watchesWritten: number }).watchesWritten === 200, st);
  const resumedBefore = counters.counterTotals()["import.resumed"] ?? 0;
  const started = await resume.resumeOnVisit(DID, pds.agent);
  check("resumed by the next process", started === true && job.runsHere(DID));
  const first = job.getJob(DID)?.progress;
  check("progress counts on from the first plan (400 of 452 done)", first?.watchesTotal === PLAYS && first.watchesWritten === 400, first);
  await until(() => job.getJob(DID)?.phase === "done");
  const done = job.getJob(DID);
  check("finished", done?.phase === "done", done?.phase);
  check("every play written exactly once", logs(pds).length === PLAYS && distinctKeys(pds) === PLAYS, { logs: logs(pds).length, distinct: distinctKeys(pds) });
  check("the result counts the whole import", done?.result?.watchesWritten === PLAYS && done.result.failures === 0, done?.result);
  check("no movie written", logs(pds).every((v) => v.mediaType === "tv"));
  check("cleaned up: the stored job is gone", store().head(DID) === null);
  check("import.resumed counted", (counters.counterTotals()["import.resumed"] ?? 0) > resumedBefore);
}

console.log("no stored sign-in: waits, then resumes at the next visit");
{
  const DID = "did:plc:zzimporttest2";
  const pds = new Pds(DID);
  resetBudgets();
  const plan = await computePlan(pds.agent, DID, parsed);
  pds.afterBatch = (n) => {
    if (n === 1) job.stopRunningImports();
  };
  job.runJobInBackground(job.beginJob(DID), pds.agent, DID, plan, "friend", "all");
  await until(() => pds.batches >= 1);
  await settled(DID);
  pds.afterBatch = null;
  store().cutLeases(durable.leaseOwner(), Date.now());
  nextProcess();
  // The scan finds no session to resume with (none is stored for the DID).
  await resume.scan();
  check("waits for a sign-in", store().head(DID)?.state === "signin" && !job.runsHere(DID), store().head(DID)?.state);
  check("status says so", resume.storedImportStatus(DID)?.waitingForSignIn === true);
  await resume.scan();
  check("a scan doesn't use up attempts while it waits", store().head(DID)?.resumes === 0, store().head(DID)?.resumes);
  check("the visit resumes it", (await resume.resumeOnVisit(DID, pds.agent)) === true);
  await until(() => job.getJob(DID)?.phase === "done");
  check("finished without duplicates", logs(pds).length === PLAYS && distinctKeys(pds) === PLAYS, { logs: logs(pds).length, job: job.getJob(DID) && { phase: job.getJob(DID)!.phase, error: job.getJob(DID)!.error, result: job.getJob(DID)!.result } });
  check("cleaned up", store().head(DID) === null);
}

console.log("a failed resume backs off and keeps the job");
{
  const DID = "did:plc:zzimporttest3";
  const pds = new Pds(DID);
  resetBudgets();
  const plan = await computePlan(pds.agent, DID, parsed);
  pds.afterBatch = (n) => {
    if (n === 1) job.stopRunningImports();
  };
  job.runJobInBackground(job.beginJob(DID), pds.agent, DID, plan, "friend", "all");
  await until(() => pds.batches >= 1);
  await settled(DID);
  pds.afterBatch = null;
  store().cutLeases(durable.leaseOwner(), Date.now());
  nextProcess();
  pds.failReads = true;
  check("resume fails (PDS unreachable)", (await resume.resumeOnVisit(DID, pds.agent)) === false);
  const h = store().head(DID);
  check("kept, one failure counted, retried later", !!h && h.resumes === 1 && h.notBefore > Date.now() && h.leaseOwner === null, h && { resumes: h.resumes });
  check("not retried before its backoff", (await resume.resumeOnVisit(DID, pds.agent)) === false);
  pds.failReads = false;
  // Backoff over (as the clock would have it): the retry finishes the job.
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(path.join(dir, durable.FILE_NAME));
  raw.prepare("UPDATE jobs SET not_before = 0").run();
  raw.close();
  check("after the backoff it resumes", (await resume.resumeOnVisit(DID, pds.agent)) === true);
  await until(() => job.getJob(DID)?.phase === "done");
  check("finished without duplicates", logs(pds).length === PLAYS && distinctKeys(pds) === PLAYS, { logs: logs(pds).length, job: job.getJob(DID) && { phase: job.getJob(DID)!.phase, error: job.getJob(DID)!.error, result: job.getJob(DID)!.result } });
}

console.log("retention: a job nobody resumes is dropped");
{
  store().save({ did: "did:plc:zzold", tier: "guest", scope: "all", diary: { kind: "publicRepo" }, exportData: toStoredExport(parsed), counts: {}, estimate: null, startedAt: 1 }, "gone", 1, 1);
  store().setState("did:plc:zzold", "signin", Date.now() - durable.RETENTION_MS - 1000);
  await resume.scan();
  check("pruned", store().head("did:plc:zzold") === null);
}

console.log("retry passes: transient failures are written on a later pass, never twice");
{
  job.RETRY_PASS_DELAYS_MS.splice(0, job.RETRY_PASS_DELAYS_MS.length, 20, 20, 20);
  const retries = () => counters.counterTotals()["import.retryPasses"] ?? 0;
  const runWith = async (did: string, fault: (n: number, values: Record<string, unknown>[]) => "fail" | "land-then-fail" | "refuse" | null) => {
    const pds = new Pds(did);
    resetBudgets();
    const plan = await computePlan(pds.agent, did, parsed);
    pds.fault = fault;
    const before = retries();
    job.runJobInBackground(job.beginJob(did), pds.agent, did, plan, "friend", "all");
    await until(() => job.getJob(did)?.phase === "done" || job.getJob(did)?.phase === "error");
    return { pds, j: job.getJob(did)!, passes: retries() - before };
  };
  {
    // Batch 1 lands but its answer is lost; batch 2 is lost outright.
    const { pds, j, passes } = await runWith("did:plc:zzimporttest6", (n) => (n === 1 ? "land-then-fail" : n === 2 ? "fail" : null));
    check("one retry pass", passes === 1, passes);
    check("every play written exactly once", logs(pds).length === PLAYS && distinctKeys(pds) === PLAYS, { logs: logs(pds).length, distinct: distinctKeys(pds) });
    check("done, nothing reported missing", j.phase === "done" && j.result?.failures === 0 && j.result.watchesWritten === PLAYS, j.result);
    check("cleaned up", store().head("did:plc:zzimporttest6") === null);
  }
  {
    // Batch 1 refused (an invalid record): not retried, reported.
    const { pds, j, passes } = await runWith("did:plc:zzimporttest7", (n) => (n === 1 ? "refuse" : null));
    check("a refused batch is not retried", passes === 0, passes);
    check("reported as permanent failures", j.result?.failedPermanent === 200 && j.result.failedTransient === 0 && j.result.failures === 200, j.result);
    check("the rest written once", logs(pds).length === PLAYS - 200 && distinctKeys(pds) === PLAYS - 200, logs(pds).length);
  }
  {
    // Any batch holding one particular play is always lost: three retry
    // passes, then done with what is missing.
    const poison = parsed.events[parsed.events.length - 1].watchedAt;
    const { pds, j, passes } = await runWith("did:plc:zzimporttest8", (_n, values) => (values.some((v) => v.watchedAt === poison) ? "fail" : null));
    check("retries are bounded (three passes)", passes === 3, passes);
    check("ends reporting the transient failures", j.phase === "done" && (j.result?.failedTransient ?? 0) > 0, j.result);
    check("nothing written twice", logs(pds).length === distinctKeys(pds) && logs(pds).length + (j.result?.failedTransient ?? 0) === PLAYS, { logs: logs(pds).length, failed: j.result?.failedTransient });
  }
}

console.log("ratings: old stored jobs, lost batches, the ratings scope");
{
  // An export with ratings: 452 plays plus two show and one season rating.
  const withRatings = {
    listEntries: () => ["watched-history-1.json", "ratings-shows.json", "ratings-seasons.json"],
    read: (n: string) =>
      JSON.stringify(
        n === "ratings-shows.json"
          ? [
              { rated_at: "2023-01-01T00:00:00.000Z", rating: 8, type: "show", show: { title: "zz-import-test show 1396", ids: { tmdb: 1396 } } },
              { rated_at: "2023-01-01T00:00:00.000Z", rating: 5, type: "show", show: { title: "zz-import-test show 1399", ids: { tmdb: 1399 } } },
            ]
          : n === "ratings-seasons.json"
            ? [{ rated_at: "2023-01-01T00:00:00.000Z", rating: 9, type: "season", season: { number: 2, ids: { tmdb: 3573 } }, show: { title: "zz-import-test show 1396", ids: { tmdb: 1396 } } }]
            : history,
      ),
  };
  const parsedR = parseExport(withRatings, withRatings.listEntries());
  const ratingKeys = (pds: Pds) => [...pds.coll(RATING_COLLECTION).keys()].sort().join();

  {
    // A job a build from before ratings stored: no ratings in its export,
    // none in its counts.
    const DID = "did:plc:zzimporttest9";
    const pds = new Pds(DID);
    resetBudgets();
    const plan = await computePlan(pds.agent, DID, parsed);
    const exportData = JSON.parse(JSON.stringify(toStoredExport(parsed)));
    delete exportData.ratings;
    delete exportData.ratingsSkipped;
    const counts = JSON.parse(JSON.stringify(plan.counts));
    delete counts.ratings;
    store().save({ did: DID, tier: "friend", scope: "all", diary: { kind: "publicRepo" }, exportData, counts, estimate: null, startedAt: Date.now() }, "an-old-build", 1, 1);
    nextProcess();
    check("status of the old job reads", resume.storedImportStatus(DID)?.counts?.watchesToWrite === PLAYS);
    check("it resumes", (await resume.resumeOnVisit(DID, pds.agent)) === true);
    await until(() => job.getJob(DID)?.phase === "done" || job.getJob(DID)?.phase === "error");
    const j = job.getJob(DID);
    check("finished: every play once, no rating", j?.phase === "done" && logs(pds).length === PLAYS && distinctKeys(pds) === PLAYS && pds.coll(RATING_COLLECTION).size === 0, j && { phase: j.phase, error: j.error });
    check("its summary has empty ratings", JSON.stringify(job.summaryFields(j!.summary!, null).ratings) === JSON.stringify({ shows: 0, seasons: 0, toCreate: 0, showsToCreate: 0, seasonsToCreate: 0, existing: 0, needSignIn: 0, episodesSkipped: 0, moviesSkipped: 0, noTmdb: 0, invalid: 0 }));
  }
  {
    // The ratings batch lands, its answer is lost: the retry pass plans
    // again, finds them, writes nothing twice.
    const DID = "did:plc:zzimporttest10";
    const pds = new Pds(DID);
    resetBudgets();
    const plan = await computePlan(pds.agent, DID, parsedR);
    check("plan: three ratings", plan.counts.ratings.toCreate === 3, plan.counts.ratings);
    pds.ratingFault = (n) => (n === 1 ? "land-then-fail" : null);
    const before = counters.counterTotals()["import.retryPasses"] ?? 0;
    job.runJobInBackground(job.beginJob(DID), pds.agent, DID, plan, "friend", "all");
    await until(() => job.getJob(DID)?.phase === "done" || job.getJob(DID)?.phase === "error");
    const j = job.getJob(DID)!;
    check("one retry pass", (counters.counterTotals()["import.retryPasses"] ?? 0) - before === 1);
    check("the ratings once, at their keys", ratingKeys(pds) === "1396,1396-s2,1399" && pds.ratingBatches === 1, { keys: ratingKeys(pds), batches: pds.ratingBatches });
    check("done, nothing missing, counted as written", j.phase === "done" && j.result?.failures === 0 && j.result.ratingsWritten === 3 && j.progress?.ratingsWritten === 3, j.result);
    check("every play once", logs(pds).length === PLAYS && distinctKeys(pds) === PLAYS);
  }
  {
    // Scope "ratings", killed before its write and resumed by the next
    // process: stored with its scope, writes only the ratings.
    const DID = "did:plc:zzimporttest11";
    const pds = new Pds(DID);
    resetBudgets();
    const plan = await computePlan(pds.agent, DID, parsedR);
    const j = job.beginJob(DID);
    job.runJobInBackground(j, pds.agent, DID, plan, "guest", "ratings");
    check("stored with its scope", store().head(DID)?.scope === "ratings", store().head(DID)?.scope);
    // The guest slot is free, so it may already be running: stop it before
    // it writes, as SIGTERM would, and let the next process take over.
    job.stopRunningImports();
    await settled(DID);
    store().cutLeases(durable.leaseOwner(), Date.now());
    nextProcess();
    pds.coll(RATING_COLLECTION).clear();
    check("resumed", (await resume.resumeOnVisit(DID, pds.agent)) === true);
    await until(() => job.getJob(DID)?.phase === "done" || job.getJob(DID)?.phase === "error");
    const done = job.getJob(DID)!;
    check("only ratings written", ratingKeys(pds) === "1396,1396-s2,1399" && logs(pds).length === 0 && done.result?.ratingsWritten === 3 && done.scope === "ratings", { keys: ratingKeys(pds), logs: logs(pds).length, result: done.result });
    check("cleaned up", store().head(DID) === null);
  }
}

console.log("SIGTERM stops a running import between writes and keeps it");
{
  const DID = "did:plc:zzimporttest4";
  const pds = new Pds(DID);
  resetBudgets();
  const plan = await computePlan(pds.agent, DID, parsed);
  resume.startImportResume();
  pds.afterBatch = (n) => {
    if (n === 1) process.emit("SIGTERM");
  };
  job.runJobInBackground(job.beginJob(DID), pds.agent, DID, plan, "friend", "all");
  await until(() => pds.batches >= 1);
  await sleep(600);
  const h = store().head(DID);
  check("no write after the signal", pds.batches === 1 && logs(pds).length === 200, pds.batches);
  check("kept for the next process, lease ends within the grace period", !!h && (h.leaseUntil ?? Infinity) <= Date.now() + durable.STOP_GRACE_MS, h && h.leaseUntil);
  check("progress written down", (h?.progress as { watchesWritten: number } | null)?.watchesWritten !== undefined);
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
