/**
 * Standalone checks for the PDS write budget (src/lib/atproto/writeBudget.ts):
 * the importer and the lexicon migration stop at the reserve and go on after
 * the reset, interactive writes keep working meanwhile, a refused interactive
 * write becomes a 429 with a plain message, the import estimate, the
 * header-less fallback pace, and the private-note path under a refusal. No
 * test framework and NO network: every PDS call goes to a fake agent that
 * enforces Bluesky's points budget (fixed hourly and daily windows, from the
 * first write) and sends the ratelimit-* headers; TMDB goes to a stub fetch;
 * the clock is fake. Run with `node scripts/rate-limit-check.ts`
 * (Node >= 22.18). Exits non-zero on any failed check.
 */
import {
  BULK_HOURLY_RESERVE,
  DAY_MS,
  FALLBACK_HOURLY_POINTS,
  HOUR_MS,
  PROBE_POINTS,
  RateLimitedError,
  assertWriteBudget,
  bulkAllowance,
  bulkDurationMs,
  importEstimateMessage,
  rateLimitMessage,
  resetBudgets,
  setClock,
} from "../src/lib/atproto/writeBudget.ts";
import { aboutDuration } from "../src/lib/format.ts";
import { PUBLIC_REPO, createRecord, putRecord } from "../src/lib/atproto/write.ts";
import { computePlan, executeImport, planPoints, type ImportProgress } from "../src/lib/import/importer.ts";
import type { ParsedExport, PlayEvent } from "../src/lib/import/parse.ts";
import { groupWorks } from "../src/lib/import/parse.ts";
import { upstreamError } from "../src/lib/apiErrors.ts";
import { LOG_COLLECTION, NOTE_COLLECTION, createWithPrivateNote, editLog } from "../src/lib/atproto/privateNotes.ts";
import { copyListsFromPopfeed } from "../src/lib/atproto/listCopy.ts";
import { formatSpaceUri } from "../src/lib/atproto/space-uri.ts";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

// --- fake clock --------------------------------------------------------------

const T0 = Date.UTC(2026, 11, 6, 12, 0, 0);
let clockNow = T0;
// Runs (awaited) before each sleep advances the clock: lets a check act
// while a bulk job is waiting.
let beforeSleep: ((ms: number) => Promise<void>) | null = null;
let sleeps: number[] = [];
setClock({
  now: () => clockNow,
  sleep: async (ms) => {
    sleeps.push(ms);
    if (beforeSleep) await beforeSleep(ms);
    clockNow += Math.max(0, ms);
  },
});

// --- fake TMDB ---------------------------------------------------------------

process.env.TMDB_API_KEY = "stub";
globalThis.fetch = (async (input: unknown) => {
  const url = new URL(String(input));
  const id = Number(url.pathname.split("/").pop());
  return new Response(JSON.stringify({ id, name: `Show ${id}`, title: `Movie ${id}`, number_of_episodes: 100000, genres: [] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}) as typeof fetch;

// --- fake PDS ----------------------------------------------------------------

interface Window {
  start: number | null;
  used: number;
}

interface FakeOpts {
  host?: string;
  headers?: boolean; // send ratelimit-* headers (default true)
  hourly?: number;
  daily?: number;
  spacesCount?: boolean; // space writes spend the same budget (default true)
}

class FakePds {
  opts: Required<FakeOpts>;
  hour: Window = { start: null, used: 0 };
  day: Window = { start: null, used: 0 };
  records = new Map<string, Map<string, Record<string, unknown>>>(); // "space|collection" -> rkey -> value
  refused = 0;
  minHourRemaining = Infinity; // lowest hourly remaining after any accepted write
  // Force the next N writes (optionally only to one kind) to be refused.
  refuseNext: { n: number; kind?: "space" | "repo"; resetInMs: number } | null = null;
  seq = 0;
  agent: Record<string, unknown>;

  constructor(opts: FakeOpts = {}) {
    this.opts = {
      host: opts.host ?? "lionsmane.us-east.host.bsky.network",
      headers: opts.headers ?? true,
      hourly: opts.hourly ?? 5000,
      daily: opts.daily ?? 35000,
      spacesCount: opts.spacesCount ?? true,
    };
    const repo = this.ns("repo");
    const space = this.ns("space");
    this.agent = {
      pdsUrl: new URL(`https://${this.opts.host}`),
      com: { atproto: { repo, space } },
    };
  }

  coll(space: string | undefined, collection: string) {
    const k = `${space ?? ""}|${collection}`;
    let m = this.records.get(k);
    if (!m) this.records.set(k, (m = new Map()));
    return m;
  }

  roll(w: Window, len: number) {
    if (w.start !== null && clockNow >= w.start + len) {
      w.start = null;
      w.used = 0;
    }
  }

  tightest(): Record<string, string> {
    if (!this.opts.headers) return {};
    const h = { limit: this.opts.hourly, rem: this.opts.hourly - this.hour.used, reset: (this.hour.start ?? clockNow) + HOUR_MS, w: 3600 };
    const d = { limit: this.opts.daily, rem: this.opts.daily - this.day.used, reset: (this.day.start ?? clockNow) + DAY_MS, w: 86400 };
    const t = d.rem < h.rem ? d : h;
    return {
      "ratelimit-limit": String(t.limit),
      "ratelimit-remaining": String(Math.max(0, t.rem)),
      "ratelimit-reset": String(Math.floor(t.reset / 1000)),
      "ratelimit-policy": `${t.limit};w=${t.w}`,
    };
  }

  spend(points: number, kind: "space" | "repo") {
    this.roll(this.hour, HOUR_MS);
    this.roll(this.day, DAY_MS);
    if (this.refuseNext && this.refuseNext.n > 0 && (!this.refuseNext.kind || this.refuseNext.kind === kind)) {
      this.refuseNext.n--;
      this.refused++;
      const reset = clockNow + this.refuseNext.resetInMs;
      throw Object.assign(new Error("Rate Limit Exceeded"), {
        status: 429,
        error: "RateLimitExceeded",
        headers: this.opts.headers
          ? { "ratelimit-limit": "5000", "ratelimit-remaining": "0", "ratelimit-reset": String(Math.floor(reset / 1000)), "ratelimit-policy": "5000;w=3600" }
          : {},
      });
    }
    if (kind === "space" && !this.opts.spacesCount) return this.tightest();
    if (this.opts.hourly - this.hour.used < points || this.opts.daily - this.day.used < points) {
      this.refused++;
      const hourShort = this.opts.hourly - this.hour.used < points;
      const reset = hourShort ? (this.hour.start ?? clockNow) + HOUR_MS : (this.day.start ?? clockNow) + DAY_MS;
      throw Object.assign(new Error("Rate Limit Exceeded"), {
        status: 429,
        error: "RateLimitExceeded",
        headers: this.opts.headers
          ? {
              "ratelimit-limit": String(hourShort ? this.opts.hourly : this.opts.daily),
              "ratelimit-remaining": "0",
              "ratelimit-reset": String(Math.floor(reset / 1000)),
              "ratelimit-policy": hourShort ? `${this.opts.hourly};w=3600` : `${this.opts.daily};w=86400`,
            }
          : {},
      });
    }
    if (this.hour.start === null) this.hour.start = clockNow;
    if (this.day.start === null) this.day.start = clockNow;
    this.hour.used += points;
    this.day.used += points;
    this.minHourRemaining = Math.min(this.minHourRemaining, this.opts.hourly - this.hour.used);
    return this.tightest();
  }

  ns(kind: "repo" | "space") {
    const self = this;
    const did = "did:plc:fake";
    const uri = (space: string | undefined, c: string, rkey: string) =>
      space ? `${space}/${c}/${rkey}` : `at://${did}/${c}/${rkey}`;
    return {
      async createRecord(p: { space?: string; collection: string; rkey?: string; record: Record<string, unknown> }) {
        const headers = self.spend(3, kind);
        const rkey = p.rkey ?? `r${String(++self.seq).padStart(8, "0")}`;
        self.coll(p.space, p.collection).set(rkey, p.record);
        return { data: { uri: uri(p.space, p.collection, rkey), cid: `cid${self.seq}` }, headers };
      },
      async putRecord(p: { space?: string; collection: string; rkey: string; record: Record<string, unknown> }) {
        const exists = self.coll(p.space, p.collection).has(p.rkey);
        const headers = self.spend(exists ? 2 : 3, kind);
        self.coll(p.space, p.collection).set(p.rkey, p.record);
        return { data: { uri: uri(p.space, p.collection, p.rkey), cid: `cid${++self.seq}` }, headers };
      },
      async deleteRecord(p: { space?: string; collection: string; rkey: string }) {
        const headers = self.spend(1, kind);
        self.coll(p.space, p.collection).delete(p.rkey);
        return { data: {}, headers };
      },
      async applyWrites(p: { space?: string; writes: Array<{ $type: string; collection: string; rkey?: string; value?: Record<string, unknown> }> }) {
        const cost = p.writes.reduce((n, w) => n + (w.$type.endsWith("#create") ? 3 : w.$type.endsWith("#update") ? 2 : 1), 0);
        const headers = self.spend(cost, kind);
        const results = p.writes.map((w) => {
          const rkey = w.rkey ?? `r${String(++self.seq).padStart(8, "0")}`;
          if (w.$type.endsWith("#delete")) {
            self.coll(p.space, w.collection).delete(rkey);
            return {};
          }
          self.coll(p.space, w.collection).set(rkey, w.value ?? {});
          return { uri: uri(p.space, w.collection, rkey), cid: `cid${self.seq}` };
        });
        return { data: { results }, headers };
      },
      async listRecords(p: { space?: string; collection: string; limit?: number; cursor?: string }) {
        const all = [...self.coll(p.space, p.collection).entries()].sort(([a], [b]) => (a < b ? -1 : 1));
        const from = p.cursor ? all.findIndex(([k]) => k > (p.cursor as string)) : 0;
        const page = from < 0 ? [] : all.slice(from, from + (p.limit ?? 50));
        const cursor = page.length === (p.limit ?? 50) ? page[page.length - 1][0] : undefined;
        return {
          data: {
            records: page.map(([rkey, value]) =>
              kind === "space"
                ? { collection: p.collection, rkey, cid: "c", value }
                : { uri: uri(undefined, p.collection, rkey), cid: "c", value },
            ),
            cursor,
          },
        };
      },
      async getRecord(p: { space?: string; collection: string; rkey: string }) {
        const v = self.coll(p.space, p.collection).get(p.rkey);
        if (!v) throw Object.assign(new Error("not found"), { status: 400, error: "RecordNotFound" });
        return { data: { uri: uri(p.space, p.collection, p.rkey), cid: "c", value: v } };
      },
    };
  }
}

const DID = "did:plc:fake";
const asAgent = (p: FakePds) => p.agent as never;

function fresh(opts: FakeOpts = {}): FakePds {
  resetBudgets();
  clockNow = T0;
  beforeSleep = null;
  sleeps = [];
  return new FakePds(opts);
}

function parsedShow(plays: number, showId = 1399): ParsedExport {
  const events: PlayEvent[] = Array.from({ length: plays }, (_, i) => ({
    workTmdbId: showId,
    workTitle: "A Show",
    watchedAt: new Date(Date.UTC(2020, 0, 1) + i * 60_000).toISOString(),
    season: 1 + Math.floor(i / 1000),
    episode: 1 + (i % 1000),
  }));
  return {
    events,
    rewatchFlags: events.map(() => false),
    works: groupWorks(events),
    watchlistEntries: [],
    customLists: [],
    skippedNoTmdb: 0,
    historyFileCount: 1,
    moviesSkipped: { plays: 0, titles: 0, watchlist: 0, lists: 0 },
  };
}

async function runImport(pds: FakePds, plays: number) {
  const plan = await computePlan(asAgent(pds), DID, parsedShow(plays));
  const points = planPoints(plan); // before the run adds lists to the plan
  const progress: ImportProgress[] = [];
  const result = await executeImport(asAgent(pds), DID, plan, {
    onProgress: (p) => progress.push(p),
    pace: { batchPauseMs: 0 },
  });
  return { points, progress, result };
}

// --- 1. importer stops at the reserve, resumes after the reset ----------------

console.log("importer: stops at the reserve, resumes after the hourly reset");
{
  const pds = fresh();
  let interactive: { ok: number; failed: string[] } = { ok: 0, failed: [] };
  let pausedSeen: ImportProgress | null = null;
  // While the import waits: log 5 episodes interactively (create + shelf update).
  beforeSleep = async () => {
    if (interactive.ok > 0 || interactive.failed.length > 0) return;
    for (let i = 0; i < 5; i++) {
      try {
        const c = await createRecord(asAgent(pds), PUBLIC_REPO, { repo: DID, collection: "at.stim.tv.listItem", record: { n: i } });
        await putRecord(asAgent(pds), PUBLIC_REPO, { repo: DID, collection: "at.stim.tv.listItem", rkey: c.uri.split("/").pop() as string, record: { n: i, more: true } });
        await createRecord(asAgent(pds), PUBLIC_REPO, { repo: DID, collection: LOG_COLLECTION, record: { i } });
        interactive.ok++;
      } catch (err) {
        interactive.failed.push((err as Error).message);
      }
    }
  };
  const { points, progress, result } = await runImport(pds, 2000);
  pausedSeen = progress.find((p) => p.rateLimitedUntil !== null) ?? null;
  // The shelf lists come with the account's one-time copy, not the import.
  check("plan cost: 2,000 plays + 1 show = 6,003 points", points === 2000 * 3 + 3, points);
  check(
    "its estimate on a limited server: one reset (6,009 points > 4,000 a window)",
    importEstimateMessage(points, true) === "About 60 minutes. Your server limits writes.",
    importEstimateMessage(points, true),
  );
  check("every play written", result.watchesWritten === 2000 && result.failures === 0, result);
  check("never refused by the server (no 429)", pds.refused === 0, pds.refused);
  check(
    `hourly remaining never below the reserve (${BULK_HOURLY_RESERVE}) from bulk writes alone`,
    pds.minHourRemaining >= BULK_HOURLY_RESERVE - 5 * 8,
    pds.minHourRemaining,
  );
  check("paused for the hour, with when it resumes", pausedSeen?.pausedReason === "hour" && (pausedSeen?.rateLimitedUntil ?? 0) >= T0 + HOUR_MS - 1000, pausedSeen);
  check("took past the first hourly reset (fake clock)", clockNow >= T0 + HOUR_MS, clockNow - T0);
  check("pause cleared once writing resumed", progress[progress.length - 1].rateLimitedUntil === null);
  check("interactive logs during the pause all succeeded", interactive.ok === 5 && interactive.failed.length === 0, interactive);
  check("first bulk write was a small probe", PROBE_POINTS <= 30);
}

console.log("importer: stops for the day at the daily reserve");
{
  const pds = fresh();
  let minDayRemaining = Infinity;
  beforeSleep = async () => {
    minDayRemaining = Math.min(minDayRemaining, 35000 - pds.day.used);
  };
  const { result, progress } = await runImport(pds, 12000);
  check("all 12,000 written, no 429", result.watchesWritten === 12000 && pds.refused === 0, { result, refused: pds.refused });
  check("paused for the day at some point", progress.some((p) => p.pausedReason === "day"));
  check("daily remaining never below the reserve (3,000)", minDayRemaining >= 3000, minDayRemaining);
  check("took past the daily reset", clockNow - T0 >= DAY_MS, (clockNow - T0) / HOUR_MS);
}

// --- 2. interactive 429 -> 429 response with minutes --------------------------

console.log("interactive write refused: 429 with a plain message");
{
  const pds = fresh();
  pds.refuseNext = { n: 1, resetInMs: 12 * 60_000 };
  let err: unknown = null;
  try {
    await createRecord(asAgent(pds), PUBLIC_REPO, { repo: DID, collection: LOG_COLLECTION, record: {} });
  } catch (e) {
    err = e;
  }
  check("write.ts throws RateLimitedError with the reset", err instanceof RateLimitedError && (err as RateLimitedError).resetAt === T0 + 12 * 60_000, err);
  const res = upstreamError(err);
  const body = (await res.json()) as { error?: string; retryAfter?: number };
  check("status 429", res.status === 429, res.status);
  check(
    "message names the minutes",
    body.error === "Your account's server is limiting writes right now. Try again in about 12 minutes.",
    body.error,
  );
  check("Retry-After header in seconds", res.headers.get("retry-after") === "720", res.headers.get("retry-after"));
  check("then known blocked: pre-check throws before writing", (() => {
    try {
      assertWriteBudget(DID, 5);
      return false;
    } catch (e) {
      return e instanceof RateLimitedError;
    }
  })());
  const unknown = upstreamError(new RateLimitedError(null));
  check(
    "unknown reset: 'in a little while', no Retry-After",
    unknown.status === 429 && ((await unknown.json()) as { error: string }).error === "Your account's server is limiting writes right now. Try again in a little while." && unknown.headers.get("retry-after") === null,
  );
  const other = upstreamError(new Error("PDS exploded"));
  check("other upstream failure: 503 with its message, never 502", other.status === 503 && ((await other.json()) as { error: string }).error === "PDS exploded");
  const bare = upstreamError(Object.assign(new Error("x"), { status: 429, headers: { "ratelimit-reset": String(Math.floor((clockNow + 40 * 60_000) / 1000)) } }));
  check("a bare XRPC 429 is recognised too", bare.status === 429 && ((await bare.json()) as { error: string }).error.includes("about 40 minutes"));
  check("aboutDuration: a minute / hours / days", aboutDuration(30_000) === "about a minute" && aboutDuration(3 * HOUR_MS) === "about 3 hours" && aboutDuration(3 * DAY_MS) === "about 3 days");
  check("rateLimitMessage at an exact reset", rateLimitMessage(T0 + 60 * 60_000, T0) === "Your account's server is limiting writes right now. Try again in about 60 minutes.");
}

// --- 3. estimate maths --------------------------------------------------------

console.log("import estimate");
{
  const hours = (plays: number) => bulkDurationMs(plays * 3) / HOUR_MS;
  check("1,000 plays fit the first hour", hours(1000) === 0, hours(1000));
  check("5,000 plays: 4 hourly windows -> 3 hours", hours(5000) === 3, hours(5000));
  check("20,000 plays: 8 windows on day 1, 7 more after the daily reset -> 30 hours", hours(20000) === 30, hours(20000));
  check(
    "message for a Bluesky account",
    importEstimateMessage(6800 * 3, true) === "About 5 hours. Your server limits writes.",
    importEstimateMessage(6800 * 3, true),
  );
  check(
    "a big one reads in days (40,000 plays: 32,000 points a day -> 3 days 5 hours)",
    importEstimateMessage(120000, true) === "About 3 days. Your server limits writes.",
    importEstimateMessage(120000, true),
  );
  check("a small one: a few minutes", importEstimateMessage(900, true) === "A few minutes.");
}

// --- 4. servers without headers ------------------------------------------------

console.log("no ratelimit headers: fallback pace on Bluesky hosts, normal pace elsewhere");
{
  const pds = fresh({ headers: false });
  const { result, progress } = await runImport(pds, 1500);
  const firstPause = progress.find((p) => p.rateLimitedUntil !== null);
  check("all written", result.watchesWritten === 1500 && pds.refused === 0, result);
  check(`paused at the self-imposed ${FALLBACK_HOURLY_POINTS}/hour`, firstPause?.pausedReason === "hour" && pds.hour.used <= 5000, firstPause);
  check("went past an hour", clockNow - T0 >= HOUR_MS, clockNow - T0);

  const other = fresh({ headers: false, host: "pds.example.org", hourly: 1e9, daily: 1e9 });
  const r2 = await runImport(other, 1500);
  check("self-hosted, no headers: never paused", r2.result.watchesWritten === 1500 && r2.progress.every((p) => p.rateLimitedUntil === null) && clockNow === T0, clockNow - T0);
  check("allowance unlimited there", bulkAllowance(DID).points === Infinity);
}

// --- 5. private notes under a refusal -----------------------------------------

console.log("private notes: a refusal between the space write and the public write");
{
  const spaceUri = formatSpaceUri({ authority: DID, type: "at.stim.tv.diary", skey: "diary" });
  const pds = fresh();
  const noteHook: Array<[string, string | null]> = [];
  let err: unknown = null;
  try {
    await createWithPrivateNote({
      agent: asAgent(pds),
      did: DID,
      spaceUri,
      rkey: "3lognote00001",
      text: "secret",
      log: { tmdbId: "1", mediaType: "tv", season: 1, episode: 1 },
      writePublic: async () => {
        pds.refuseNext = { n: 1, kind: "repo", resetInMs: 20 * 60_000 };
        return createRecord(asAgent(pds), PUBLIC_REPO, { repo: DID, collection: LOG_COLLECTION, rkey: "3lognote00001", record: { tmdbId: "1" } });
      },
      onNote: (k, t) => noteHook.push([k, t]),
    });
  } catch (e) {
    err = e;
  }
  const spaceNotes = [...pds.records.entries()].filter(([k]) => k.endsWith(`|${NOTE_COLLECTION}`)).reduce((n, [, m]) => n + m.size, 0);
  const publicLogs = pds.coll(undefined, LOG_COLLECTION).size;
  check("the route sees the rate limit (429), not a generic failure", err instanceof RateLimitedError, err);
  check("nothing public", publicLogs === 0, publicLogs);
  check("space note removed", spaceNotes === 0, spaceNotes);
  check("note index told: written then removed", JSON.stringify(noteHook) === JSON.stringify([["3lognote00001", "secret"], ["3lognote00001", null]]), noteHook);

  // Rollback refused too: index still cleared, delete retried after the reset.
  const pds2 = fresh();
  const hook2: Array<[string, string | null]> = [];
  let err2: unknown = null;
  try {
    await createWithPrivateNote({
      agent: asAgent(pds2),
      did: DID,
      spaceUri,
      rkey: "3lognote00002",
      text: "secret",
      log: { tmdbId: "1", mediaType: "tv" },
      writePublic: async () => {
        pds2.refuseNext = { n: 2, resetInMs: 5 * 60_000 }; // the public write AND the undo
        return createRecord(asAgent(pds2), PUBLIC_REPO, { repo: DID, collection: LOG_COLLECTION, rkey: "3lognote00002", record: {} });
      },
      onNote: (k, t) => hook2.push([k, t]),
    });
  } catch (e) {
    err2 = e;
  }
  check("refused rollback: route still sees the rate limit", err2 instanceof RateLimitedError, err2);
  check("refused rollback: index cleared anyway", hook2.length === 2 && hook2[1][1] === null, hook2);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  const left = [...pds2.records.entries()].filter(([k]) => k.endsWith(`|${NOTE_COLLECTION}`)).reduce((n, [, m]) => n + m.size, 0);
  check("refused rollback: retried after the reset and removed", left === 0 && sleeps.some((ms) => ms >= 5 * 60_000), { left, sleeps });
  check("refused rollback: nothing public", pds2.coll(undefined, LOG_COLLECTION).size === 0);

  // The space write itself refused: 429, nothing written anywhere.
  const pds3 = fresh();
  pds3.refuseNext = { n: 1, kind: "space", resetInMs: 3 * 60_000 };
  let wrotePublic = false;
  let err3: unknown = null;
  try {
    await createWithPrivateNote({
      agent: asAgent(pds3),
      did: DID,
      spaceUri,
      rkey: "3lognote00003",
      text: "x",
      log: {},
      writePublic: async () => {
        wrotePublic = true;
      },
    });
  } catch (e) {
    err3 = e;
  }
  check("space write refused: RateLimitedError, public write never tried", err3 instanceof RateLimitedError && !wrotePublic, err3);

  // An edit whose public put is refused puts the previous note back.
  const pds4 = fresh();
  pds4.coll(undefined, LOG_COLLECTION).set("3lognote00004", { tmdbId: "1", mediaType: "tv" });
  pds4.coll(spaceUri, NOTE_COLLECTION).set("3lognote00004", { text: "old note", createdAt: "2026-01-01T00:00:00Z" });
  let err4: unknown = null;
  const realPut = (pds4.agent as { com: { atproto: { repo: { putRecord: (p: never) => Promise<unknown> } } } }).com.atproto.repo;
  const origPut = realPut.putRecord;
  realPut.putRecord = async (p: never) => {
    pds4.refuseNext = { n: 1, kind: "repo", resetInMs: 60_000 };
    return origPut(p);
  };
  try {
    await editLog({
      agent: asAgent(pds4),
      did: DID,
      diary: PUBLIC_REPO,
      notes: { write: "private", spaceUri },
      rkey: "3lognote00004",
      edit: { note: "new note", apply: (r) => (r.watchedAt = "2026-01-02T00:00:00Z") },
    });
  } catch (e) {
    err4 = e;
  }
  const note4 = pds4.coll(spaceUri, NOTE_COLLECTION).get("3lognote00004");
  check("edit refused: 429 to the route", err4 instanceof RateLimitedError, err4);
  check("edit refused: space note back to what it was", note4?.text === "old note", note4);
  check("edit refused: public log unchanged", pds4.coll(undefined, LOG_COLLECTION).get("3lognote00004")?.watchedAt === undefined);
}

// --- 6. the list copy from Popfeed stops at the reserve ------------------------

console.log("list copy: stops at the reserve, goes on after the reset, lists last");
{
  const PF_LIST = "social.popfeed.feed.list";
  const PF_ITEM = "social.popfeed.feed.listItem";
  const seed = (pds: FakePds, n: number) => {
    pds.coll(undefined, PF_LIST).set("3lcw", { listType: "currently_watching_tv_shows", name: "Currently Watching", createdAt: "2026-01-01T00:00:00Z" });
    for (let i = 1; i <= n; i++) {
      pds.coll(undefined, PF_ITEM).set(`3k${String(i).padStart(6, "0")}`, {
        creativeWorkType: "tv_show",
        identifiers: { tmdbId: String(i) },
        listType: "currently_watching_tv_shows",
        listUri: `at://${DID}/${PF_LIST}/3lcw`,
        addedAt: "2026-01-01T00:00:00Z",
      });
    }
  };
  const pds = fresh();
  seed(pds, 1500);
  const popfeedBefore = JSON.stringify([...pds.coll(undefined, PF_ITEM).entries()]);
  const r1 = await copyListsFromPopfeed(asAgent(pds), DID);
  check("first run pauses (1,500 creates x 3 points > one hour's allowance)", r1.status === "paused", r1);
  check("never refused by the server", pds.refused === 0, pds.refused);
  check(`left at least the reserve (${BULK_HOURLY_RESERVE})`, pds.minHourRemaining >= BULK_HOURLY_RESERVE, pds.minHourRemaining);
  check("pause names the hourly reset", r1.status === "paused" && r1.until >= T0 + HOUR_MS - 1000 && r1.until <= T0 + HOUR_MS + 1000, r1);
  check("never slept (sign-in is never held)", sleeps.length === 0, sleeps);
  const copiedFirst = pds.coll(undefined, "at.stim.tv.listItem").size;
  check("copied some items, and no list record yet (the 'finished' mark comes last)", copiedFirst > 0 && pds.coll(undefined, "at.stim.tv.list").size === 0, copiedFirst);
  clockNow = (r1.status === "paused" ? r1.until : clockNow) + 2000;
  const r2 = await copyListsFromPopfeed(asAgent(pds), DID);
  check(
    "second run after the reset finishes, carrying on (no duplicates)",
    r2.status === "done" && !r2.already && r2.itemsAlreadyThere === copiedFirst && pds.coll(undefined, "at.stim.tv.listItem").size === 1500 &&
      pds.coll(undefined, "at.stim.tv.list").size === 3,
    r2,
  );
  check("Popfeed records untouched", JSON.stringify([...pds.coll(undefined, PF_ITEM).entries()]) === popfeedBefore && pds.coll(undefined, PF_LIST).size === 1);
  const r3 = await copyListsFromPopfeed(asAgent(pds), DID);
  check("a third run: already done, nothing read or written", r3.status === "done" && r3.already);

  // A refusal mid-copy: paused at the server's reset, not thrown.
  const pds2 = fresh();
  seed(pds2, 50);
  await createRecord(asAgent(pds2), PUBLIC_REPO, { repo: DID, collection: "x", record: {} }); // learn the budget
  pds2.refuseNext = { n: 1, resetInMs: 7 * 60_000 };
  const r4 = await copyListsFromPopfeed(asAgent(pds2), DID);
  check("refused batch: paused until the server's reset", r4.status === "paused" && r4.until === T0 + 7 * 60_000, r4);
}

setClock(null);
console.log(failures === 0 ? "\nall rate-limit checks passed" : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
