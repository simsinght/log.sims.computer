/**
 * Resource metrics, the pure part: counter deltas, samples, hourly roll-ups,
 * the summary digest and the privacy scan. No I/O, no clock, no globals, so
 * scripts/metrics-check.ts tests exactly what the server runs.
 *
 * A sample is one row of the history: the counter DELTAS over its period
 * (only the ones that moved) and the GAUGES at its end (process memory, CPU,
 * event-loop delay, file sizes, row and account counts). Every value is a
 * number; every key is from a fixed list (./counters.ts COUNTERS, the folded
 * TMDB cache counters, GAUGE_KEYS). That is the whole privacy rule: counts,
 * durations and sizes only — never a DID, handle, title, URL or note text.
 *
 * Only relative imports with .ts extensions (strip-types).
 */
import { COUNTERS, HTTP_GROUPS, PEAKS, TMDB_KINDS, TX_KINDS } from "./counters.ts";
import { RESTORE_FAILURE_KINDS } from "../atproto/restoreErrors.ts";

export const SAMPLE_VERSION = 1;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Cumulative counters read from elsewhere (the TMDB cache's own stats). */
export const FOLDED_COUNTERS = [
  "tmdb.cache.memoryHits",
  "tmdb.cache.diskHits",
  "tmdb.cache.misses",
  "tmdb.cache.staleServed",
  "tmdb.cache.backgroundRefreshes",
  "tmdb.cache.notAdmitted",
] as const;

export const GAUGE_KEYS = [
  // process
  "rssMb",
  "heapMb",
  "heapTotalMb",
  "externalMb",
  "cpuPct", // % of one core over the period
  "elP50Ms",
  "elP99Ms",
  "elMaxMs",
  "gcMaxMs", // the longest garbage-collection pause in the period
  "gcMs", // all of them, summed
  "uptimeS",
  // files (MB, two decimals)
  "dbMb",
  "dbWalMb",
  "tmdbCacheMb",
  "metricsDbMb",
  // appview rows
  "rows.accounts",
  "rows.records",
  "rows.watches",
  "rows.listItems",
  "rows.lists",
  "rows.privateNotes",
  "rows.favorites",
  "rows.ratings",
  // accounts (counts only)
  "accounts.sessions",
  "accounts.friendsCached",
  "accounts.guests",
  "accounts.testGuests",
  "accounts.indexed",
  // jetstream
  "jetstream.open", // 1 or 0
  "jetstream.dids",
  // the Activity row and suggestions (src/lib/friends)
  "network.open", // 1 or 0
  "friends.knownAccounts",
  "friends.followLists",
  "friends.bskySuggestOn", // viewers with Bluesky suggestions on
  "friends.profiles",
  "rows.networkLogs",
  // imports
  "imports.running",
  "imports.guestRunning",
  "imports.guestQueued",
  // the backdrop picker's queue at the sample (src/lib/pickQueue.ts)
  "backdrop.running", // 1 or 0
  "backdrop.waiting",
  // peaks since the last sample (./counters.ts PEAKS): the slowest response
  // per HTTP route group, the longest appview write transaction (ms)
  ...PEAKS,
] as const;

const ALLOWED_KEYS = new Set<string>([...COUNTERS, ...FOLDED_COUNTERS, ...GAUGE_KEYS]);

export type Resolution = "5m" | "1h";

export interface Sample {
  v: number;
  /** End of the period, ms epoch. */
  ts: number;
  /** Wall time the deltas cover. */
  periodMs: number;
  res: Resolution;
  /** Counter deltas over the period (zeros left out). */
  d: Record<string, number>;
  /** Gauges at the end of the period (an hourly roll-up: their mean). */
  g: Record<string, number>;
  /** Hourly roll-ups only: each gauge's peak over the hour. */
  gmax?: Record<string, number>;
}

function round(n: number, places = 2): number {
  const f = 10 ** places;
  return Math.round(n * f) / f;
}

/**
 * cur - prev for every key in `cur`, rounded, zeros dropped. A counter that
 * went down (it can't within a process; a stale `prev`) counts from zero.
 */
export function counterDeltas(
  prev: Record<string, number>,
  cur: Record<string, number>,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(cur)) {
    if (!ALLOWED_KEYS.has(k) || typeof v !== "number" || !Number.isFinite(v)) continue;
    const p = prev[k] ?? 0;
    const d = v >= p ? v - p : v;
    const r = round(d, k.endsWith("Ms") ? 1 : 2);
    if (r !== 0) out[k] = r;
  }
  return out;
}

/** Keeps only known gauge keys with finite numbers, rounded. */
export function cleanGauges(g: Partial<Record<string, number | null | undefined>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of GAUGE_KEYS) {
    const v = g[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = round(v);
  }
  return out;
}

export function makeSample(opts: {
  ts: number;
  periodMs: number;
  prevTotals: Record<string, number>;
  totals: Record<string, number>;
  gauges: Partial<Record<string, number | null | undefined>>;
}): Sample {
  return {
    v: SAMPLE_VERSION,
    ts: opts.ts,
    periodMs: Math.max(0, Math.round(opts.periodMs)),
    res: "5m",
    d: counterDeltas(opts.prevTotals, opts.totals),
    g: cleanGauges(opts.gauges),
  };
}

const POINT_IN_TIME = new Set<string>(["dbMb", "dbWalMb", "tmdbCacheMb", "metricsDbMb", "uptimeS", "jetstream.dids"]);
function isPointInTime(k: string): boolean {
  return POINT_IN_TIME.has(k) || k.startsWith("rows.") || k.startsWith("accounts.");
}

/**
 * Merges samples into one covering all of them: deltas summed, gauges
 * averaged (weighted by period), peaks kept in `gmax`. `ts` is the last one.
 */
export function mergeSamples(samples: Sample[], res: Resolution = "1h"): Sample | null {
  if (samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a.ts - b.ts);
  const d: Record<string, number> = {};
  const sum: Record<string, number> = {};
  const weight: Record<string, number> = {};
  const gmax: Record<string, number> = {};
  let periodMs = 0;
  for (const s of sorted) {
    periodMs += s.periodMs;
    for (const [k, v] of Object.entries(s.d)) d[k] = round((d[k] ?? 0) + v, k.endsWith("Ms") ? 1 : 2);
    const w = Math.max(1, s.periodMs);
    for (const [k, v] of Object.entries(s.g)) {
      sum[k] = (sum[k] ?? 0) + v * w;
      weight[k] = (weight[k] ?? 0) + w;
    }
    const peaks = s.gmax ?? s.g;
    for (const [k, v] of Object.entries(peaks)) gmax[k] = Math.max(gmax[k] ?? -Infinity, v);
  }
  const g: Record<string, number> = {};
  for (const k of Object.keys(sum)) g[k] = round(sum[k] / weight[k]);
  // Point-in-time sizes and counts: the latest value, not the mean.
  const last = sorted[sorted.length - 1].g;
  for (const k of Object.keys(last)) if (isPointInTime(k)) g[k] = last[k];
  return { v: SAMPLE_VERSION, ts: sorted[sorted.length - 1].ts, periodMs, res, d, g, gmax };
}

/** Groups 5-minute samples into clock hours (by the hour their period ends in). */
export function rollupHourly(samples: Sample[]): Sample[] {
  const byHour = new Map<number, Sample[]>();
  for (const s of samples) {
    const h = Math.floor((s.ts - 1) / HOUR) * HOUR;
    const list = byHour.get(h);
    if (list) list.push(s);
    else byHour.set(h, [s]);
  }
  const out: Sample[] = [];
  for (const [h, list] of [...byHour.entries()].sort((a, b) => a[0] - b[0])) {
    const m = mergeSamples(list, "1h");
    if (m) out.push({ ...m, ts: h + HOUR });
  }
  return out;
}

// --- the digest ---------------------------------------------------------------

export interface Digest {
  from: number;
  to: number;
  hours: number;
  samples: number;
  /** One line per area, most expensive first. */
  lines: string[];
  process: {
    cpuPctAvg: number | null;
    cpuPctPeak: number | null;
    rssMbAvg: number | null;
    rssMbPeak: number | null;
    heapMbPeak: number | null;
    eventLoopP99MsAvg: number | null;
    eventLoopP99MsPeak: number | null;
    /** The largest single event-loop delay seen (ms), and in how many samples it was over 250 ms. */
    eventLoopMaxMsPeak: number | null;
    eventLoopStalls: number;
    /** The longest garbage-collection pause seen (ms). */
    gcMaxMsPeak: number | null;
  };
  jetstream: {
    msgsPerMin: number;
    kbPerMin: number;
    applied: number;
    duplicate: number;
    ignored: number;
    cpuPct: number;
    reconnects: number;
    gapRepairs: number;
  };
  tmdb: {
    upstreamPerHour: number;
    upstreamByKind: Record<string, number>;
    cacheHitPct: number | null;
    failures: number;
    guestRefused: number;
    posterFetches: number;
  };
  pds: {
    readsPerHour: number;
    writesPerHour: number;
    reads: { bsky: number; other: number };
    writes: { bsky: number; other: number };
    failures: number;
    rateLimited: number;
    writePoints: number;
    bulkPausedMin: number;
  };
  http: Record<string, { requests: number; errors: number; avgMs: number | null; maxMs: number | null; slow: number }>;
  imports: { started: number; finished: number; failed: number; recordsWritten: number; resumed: number; stopped: number; retryPasses: number; ratingsWritten: number; ratingsNeedSignIn: number };
  /** Reading signed-in accounts' Popfeed records where they live (src/lib/sources). */
  sources: {
    popfeedPages: number;
    popfeedRefreshes: number;
    popfeedFailures: number;
    popfeedEvents: number;
    popfeedStored: number;
    popfeedDropped: number;
    popfeedRemoved: number;
    popfeedHidden: number;
    popfeedIngestFailures: number;
    popfeedBackfillRepos: number;
    popfeedBackfillPages: number;
    popfeedBackfillFailures: number;
  };
  /** Failed OAuth session restores and cleared cookies, by class; "try again" pages shown. */
  auth: { restoreFailed: Record<string, number>; cookieCleared: Record<string, number>; retryShown: number };
  /** The backdrop picker (src/lib/pickQueue.ts, src/lib/artSimilarity.ts): jobs, their main-thread step time, the longest step. */
  backdrop: {
    jobs: number;
    stepMs: number;
    stepCpuPct: number;
    stepMaxMs: number | null;
    jobMsAvg: number | null;
    measured: number;
    failed: number;
    skipped: number;
    waitingPeak: number | null;
  };
  db: {
    mb: number | null;
    walMb: number | null;
    mbPerDay: number | null;
    writeTx: number;
    writeTxCpuPct: number;
    /** The longest single write transaction (ms). */
    writeTxMaxMs: number | null;
    /** Which kind of transaction that was (./counters.ts TX_KINDS), and its COMMIT alone. */
    writeTxMaxKind: string | null;
    commitMaxMs: number | null;
    /** The longest WAL checkpoint (a worker thread: not on the event loop). */
    checkpointMaxMs: number | null;
    /** The longest TMDB disk-cache write (on the event loop) and its checkpoint (worker). */
    tmdbWriteMaxMs: number | null;
    tmdbCheckpointMaxMs: number | null;
    backfills: number;
    backfillRecords: number;
    reconciles: number;
  };
  /** Where the server's handling time went, as % of wall time over the period. */
  topConsumers: { name: string; pctOfWall: number }[];
}

function stats(values: number[]): { avg: number | null; peak: number | null } {
  if (values.length === 0) return { avg: null, peak: null };
  return { avg: round(values.reduce((a, b) => a + b, 0) / values.length), peak: round(Math.max(...values)) };
}

function fmt(n: number): string {
  if (n >= 100) return String(Math.round(n));
  if (n >= 10) return String(round(n, 1));
  return String(round(n, 2));
}

/** A short digest of `samples` (any resolution, any order). */
export function summarize(samples: Sample[]): Digest {
  const sorted = [...samples].sort((a, b) => a.ts - b.ts);
  const total = mergeSamples(sorted, "1h");
  const d = total?.d ?? {};
  const get = (k: string) => d[k] ?? 0;
  const wallMs = sorted.reduce((a, s) => a + s.periodMs, 0);
  const minutes = wallMs / MINUTE;
  const hours = wallMs / HOUR;
  const perMin = (n: number) => (minutes > 0 ? round(n / minutes) : 0);
  const perHour = (n: number) => (hours > 0 ? round(n / hours) : 0);
  const pctWall = (ms: number) => (wallMs > 0 ? round((ms / wallMs) * 100, 3) : 0);

  const gauge = (k: string, peak = false) =>
    sorted.map((s) => (peak ? (s.gmax?.[k] ?? s.g[k]) : s.g[k])).filter((v): v is number => typeof v === "number");
  const cpu = stats(gauge("cpuPct"));
  const cpuPeak = stats(gauge("cpuPct", true));
  const rss = stats(gauge("rssMb"));
  const rssPeak = stats(gauge("rssMb", true));
  const heapPeak = stats(gauge("heapMb", true));
  const el = stats(gauge("elP99Ms"));
  const elPeak = stats(gauge("elP99Ms", true));
  const elMaxPeak = stats(gauge("elMaxMs", true));
  const txMaxPeak = stats(gauge("appview.writeTxMaxMs", true));
  let txMaxKind: string | null = null;
  let txKindPeak = -1;
  for (const k of TX_KINDS) {
    const p = stats(gauge(`appview.writeTxMaxMs.${k}`, true)).peak;
    if (p !== null && p > txKindPeak) {
      txKindPeak = p;
      txMaxKind = k;
    }
  }
  const peakOf = (k: string) => stats(gauge(k, true)).peak;
  const stepMaxPeak = stats(gauge("backdrop.stepMaxMs", true));
  const waitingPeak = stats(gauge("backdrop.waiting", true));

  const upstreamByKind: Record<string, number> = {};
  let upstream = 0;
  for (const k of TMDB_KINDS) {
    const n = get(`tmdb.upstream.${k}`);
    if (n) upstreamByKind[k] = n;
    upstream += n;
  }
  const hits = get("tmdb.cache.memoryHits") + get("tmdb.cache.diskHits") + get("tmdb.cache.staleServed");
  const lookups = hits + get("tmdb.cache.misses");
  const cacheHitPct = lookups > 0 ? round((hits / lookups) * 100, 1) : null;

  const http: Digest["http"] = {};
  for (const grp of HTTP_GROUPS) {
    const n = get(`http.${grp}.requests`);
    if (!n) continue;
    http[grp] = {
      requests: n,
      errors: get(`http.${grp}.errors`),
      avgMs: round(get(`http.${grp}.ms`) / n, 1),
      maxMs: stats(gauge(`http.${grp}.maxMs`, true)).peak,
      slow: get(`http.${grp}.slow`),
    };
  }

  // DB growth: first to last dbMb, scaled to a day (needs an hour of span).
  const dbSeries = sorted.filter((s) => typeof s.g.dbMb === "number");
  let mbPerDay: number | null = null;
  if (dbSeries.length >= 2) {
    const a = dbSeries[0];
    const b = dbSeries[dbSeries.length - 1];
    const span = b.ts - a.ts;
    if (span >= HOUR) mbPerDay = round(((b.g.dbMb - a.g.dbMb) / span) * DAY);
  }
  const lastG = sorted.length ? sorted[sorted.length - 1].g : {};

  const consumers: { name: string; pctOfWall: number }[] = [
    { name: "jetstream event handling", pctOfWall: pctWall(get("jetstream.handleMs")) },
    { name: "appview write transactions", pctOfWall: pctWall(get("appview.writeTxMs")) },
    { name: "appview backfills (incl. PDS wait)", pctOfWall: pctWall(get("appview.backfillMs")) },
    { name: "tmdb upstream (wait)", pctOfWall: pctWall(get("tmdb.upstreamMs")) },
    { name: "backdrop picker maths", pctOfWall: pctWall(get("backdrop.stepMs")) },
    ...HTTP_GROUPS.map((grp) => ({ name: `http ${grp}`, pctOfWall: pctWall(get(`http.${grp}.ms`)) })),
    { name: "metrics sampler", pctOfWall: pctWall(get("metrics.sampleMs")) },
  ]
    .filter((c) => c.pctOfWall > 0)
    .sort((a, b) => b.pctOfWall - a.pctOfWall);

  const digest: Digest = {
    from: sorted.length ? sorted[0].ts - sorted[0].periodMs : 0,
    to: sorted.length ? sorted[sorted.length - 1].ts : 0,
    hours: round(hours),
    samples: sorted.length,
    lines: [],
    process: {
      cpuPctAvg: cpu.avg,
      cpuPctPeak: cpuPeak.peak,
      rssMbAvg: rss.avg,
      rssMbPeak: rssPeak.peak,
      heapMbPeak: heapPeak.peak,
      eventLoopP99MsAvg: el.avg,
      eventLoopP99MsPeak: elPeak.peak,
      eventLoopMaxMsPeak: elMaxPeak.peak,
      eventLoopStalls: get("metrics.eventLoopStalls"),
      gcMaxMsPeak: stats(gauge("gcMaxMs", true)).peak,
    },
    jetstream: {
      msgsPerMin: perMin(get("jetstream.messages")),
      kbPerMin: perMin(get("jetstream.bytes") / 1024),
      applied: get("jetstream.applied"),
      duplicate: get("jetstream.duplicate"),
      ignored: get("jetstream.ignored"),
      cpuPct: pctWall(get("jetstream.handleMs")),
      reconnects: get("jetstream.reconnects"),
      gapRepairs: get("jetstream.gapRepairs"),
    },
    tmdb: {
      upstreamPerHour: perHour(upstream),
      upstreamByKind,
      cacheHitPct,
      failures: get("tmdb.upstreamFailures"),
      guestRefused: get("tmdb.guestRefused"),
      posterFetches: get("tmdb.posterFetches"),
    },
    pds: {
      readsPerHour: perHour(get("pds.read.bsky") + get("pds.read.other")),
      writesPerHour: perHour(get("pds.write.bsky") + get("pds.write.other")),
      reads: { bsky: get("pds.read.bsky"), other: get("pds.read.other") },
      writes: { bsky: get("pds.write.bsky"), other: get("pds.write.other") },
      failures: get("pds.readFailures") + get("pds.writeFailures"),
      rateLimited: get("pds.rateLimited"),
      writePoints: get("pds.writePoints"),
      bulkPausedMin: round(get("pds.bulkPausedMs") / MINUTE, 1),
    },
    http,
    auth: {
      restoreFailed: Object.fromEntries(RESTORE_FAILURE_KINDS.map((k) => [k, get(`auth.restoreFailed.${k}`)])),
      cookieCleared: Object.fromEntries(RESTORE_FAILURE_KINDS.map((k) => [k, get(`auth.cookieCleared.${k}`)])),
      retryShown: get("auth.retryShown"),
    },
    imports: {
      started: get("import.started"),
      finished: get("import.finished"),
      failed: get("import.failed"),
      recordsWritten: get("import.recordsWritten"),
      resumed: get("import.resumed"),
      stopped: get("import.stopped"),
      retryPasses: get("import.retryPasses"),
      ratingsWritten: get("import.ratingsWritten"),
      ratingsNeedSignIn: get("import.ratingsNeedSignIn"),
    },
    sources: {
      popfeedPages: get("sources.popfeedPages"),
      popfeedRefreshes: get("sources.popfeedRefreshes"),
      popfeedFailures: get("sources.popfeedFailures"),
      popfeedEvents: get("popfeed.events"),
      popfeedStored: get("popfeed.stored"),
      popfeedDropped: get("popfeed.dropped"),
      popfeedRemoved: get("popfeed.removed"),
      popfeedHidden: get("popfeed.hidden"),
      popfeedIngestFailures: get("popfeed.failures"),
      popfeedBackfillRepos: get("popfeed.backfillRepos"),
      popfeedBackfillPages: get("popfeed.backfillPages"),
      popfeedBackfillFailures: get("popfeed.backfillFailures"),
    },
    backdrop: {
      jobs: get("backdrop.jobs"),
      stepMs: round(get("backdrop.stepMs"), 0),
      stepCpuPct: pctWall(get("backdrop.stepMs")),
      stepMaxMs: stepMaxPeak.peak,
      jobMsAvg: get("backdrop.jobs") > 0 ? round(get("backdrop.jobMs") / get("backdrop.jobs"), 0) : null,
      measured: get("backdrop.measured"),
      failed: get("backdrop.failed"),
      skipped: get("backdrop.skipped"),
      waitingPeak: waitingPeak.peak,
    },
    db: {
      mb: typeof lastG.dbMb === "number" ? lastG.dbMb : null,
      walMb: typeof lastG.dbWalMb === "number" ? lastG.dbWalMb : null,
      mbPerDay,
      writeTx: get("appview.writeTx"),
      writeTxCpuPct: pctWall(get("appview.writeTxMs")),
      writeTxMaxMs: txMaxPeak.peak,
      writeTxMaxKind: txMaxKind,
      commitMaxMs: peakOf("appview.commitMaxMs"),
      checkpointMaxMs: peakOf("appview.checkpointMaxMs"),
      tmdbWriteMaxMs: peakOf("tmdbCache.writeMaxMs"),
      tmdbCheckpointMaxMs: peakOf("tmdbCache.checkpointMaxMs"),
      backfills: get("appview.backfills"),
      backfillRecords: get("appview.backfillRecords"),
      reconciles: get("appview.reconciles"),
    },
    topConsumers: consumers.slice(0, 5),
  };

  const L = digest.lines;
  if (sorted.length === 0) {
    L.push("no samples in this period");
    return digest;
  }
  const p = digest.process;
  L.push(
    `process: cpu ${fmt(p.cpuPctAvg ?? 0)}% avg, ${fmt(p.cpuPctPeak ?? 0)}% peak; RSS ${fmt(p.rssMbAvg ?? 0)} MB avg, ${fmt(p.rssMbPeak ?? 0)} MB peak; event-loop p99 ${fmt(p.eventLoopP99MsAvg ?? 0)} ms avg, ${fmt(p.eventLoopP99MsPeak ?? 0)} ms peak`,
  );
  L.push(
    `event-loop max peak: ${p.eventLoopMaxMsPeak === null ? "not measured" : `${fmt(p.eventLoopMaxMsPeak)} ms`}; ${p.eventLoopStalls} samples with a stall over 250 ms${p.gcMaxMsPeak === null ? "" : `; longest GC pause ${fmt(p.gcMaxMsPeak)} ms`}`,
  );
  const j = digest.jetstream;
  L.push(
    `jetstream: ${fmt(j.msgsPerMin)} msgs/min, ${fmt(j.kbPerMin)} KB/min, ${fmt(j.cpuPct)}% of wall handling; ${j.applied} applied, ${j.duplicate} duplicate, ${j.ignored} ignored; ${j.reconnects} reconnects, ${j.gapRepairs} gap repairs`,
  );
  const t = digest.tmdb;
  L.push(
    `tmdb: ${fmt(t.upstreamPerHour)} upstream calls/h, ${t.cacheHitPct === null ? "no cached lookups" : `${fmt(t.cacheHitPct)}% cache hits`}; ${t.failures} failures, ${t.guestRefused} guest refusals`,
  );
  const ps = digest.pds;
  L.push(
    `pds: ${fmt(ps.readsPerHour)} reads/h, ${fmt(ps.writesPerHour)} writes/h (bsky ${ps.reads.bsky + ps.writes.bsky}, other ${ps.reads.other + ps.writes.other}); ${ps.failures} failures, ${ps.rateLimited} rate-limited, ${ps.writePoints} write points, ${fmt(ps.bulkPausedMin)} min bulk paused`,
  );
  const httpParts = Object.entries(http).map(
    ([grp, h]) =>
      `${grp} ${h.requests} (${h.errors} 5xx, ${fmt(h.avgMs ?? 0)} ms avg${h.maxMs === null ? "" : `, ${fmt(h.maxMs)} ms max`}, ${h.slow} over 1 s)`,
  );
  L.push(`http: ${httpParts.length ? httpParts.join(", ") : "no requests"}`);
  const db = digest.db;
  L.push(
    `db: ${db.mb === null ? "off" : `${fmt(db.mb)} MB`}${db.mbPerDay === null ? "" : `, ${db.mbPerDay >= 0 ? "+" : ""}${fmt(db.mbPerDay)} MB/day`}; ${db.writeTx} write tx (${fmt(db.writeTxCpuPct)}% of wall${db.writeTxMaxMs === null ? "" : `, longest ${fmt(db.writeTxMaxMs)} ms${db.writeTxMaxKind ? ` (${db.writeTxMaxKind}` + (db.commitMaxMs === null ? ")" : `; longest commit ${fmt(db.commitMaxMs)} ms)`) : ""}`}), ${db.backfills} backfills (${db.backfillRecords} records), ${db.reconciles} reconciles${db.checkpointMaxMs === null ? "" : `; checkpoints off the loop, longest ${fmt(db.checkpointMaxMs)} ms`}${db.tmdbWriteMaxMs === null ? "" : `; tmdb cache write longest ${fmt(db.tmdbWriteMaxMs)} ms`}${db.tmdbCheckpointMaxMs === null ? "" : ` (checkpoint ${fmt(db.tmdbCheckpointMaxMs)} ms)`}`,
  );
  const bd = digest.backdrop;
  L.push(
    `backdrop picker: ${bd.jobs} jobs (${bd.jobMsAvg === null ? "none run" : `${fmt(bd.jobMsAvg)} ms avg`}), ${fmt(bd.stepMs)} ms of maths (${fmt(bd.stepCpuPct)}% of wall${bd.stepMaxMs === null ? "" : `, longest step ${fmt(bd.stepMaxMs)} ms`}); ${bd.measured} measured, ${bd.failed} failed, ${bd.skipped} skipped; queue peak ${bd.waitingPeak ?? 0} waiting`,
  );
  const au = digest.auth;
  const nonZero = (r: Record<string, number>) =>
    Object.entries(r).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`).join(", ") || "none";
  L.push(
    `auth: restore failures ${nonZero(au.restoreFailed)}; cookies cleared ${nonZero(au.cookieCleared)}; try-again pages ${au.retryShown}`,
  );
  const im = digest.imports;
  if (im.started || im.finished || im.failed || im.resumed) {
    L.push(
      `imports: ${im.started} started, ${im.resumed} resumed, ${im.finished} finished, ${im.failed} failed, ${im.recordsWritten} records written`,
    );
  }
  if (digest.topConsumers.length) {
    L.push(`top: ${digest.topConsumers.map((c) => `${c.name} ${fmt(c.pctOfWall)}%`).join(", ")}`);
  }
  return digest;
}

// --- the series ---------------------------------------------------------------

/** A compact column-wise series: one array per field, aligned with `ts`. */
export function compactSeries(samples: Sample[], fields: readonly string[]): {
  ts: number[];
  fields: Record<string, (number | null)[]>;
} {
  const sorted = [...samples].sort((a, b) => a.ts - b.ts);
  const out: Record<string, (number | null)[]> = {};
  for (const f of fields) {
    out[f] = sorted.map((s) => {
      if (f.startsWith("d.")) return s.d[f.slice(2)] ?? 0;
      if (f.startsWith("max.")) return s.gmax?.[f.slice(4)] ?? s.g[f.slice(4)] ?? null;
      // A peak gauge (elMaxMs, *.maxMs, *MaxMs): an hourly row's peak, not its mean.
      if (/maxms$/i.test(f)) return s.gmax?.[f] ?? s.g[f] ?? null;
      return s.g[f] ?? null;
    });
  }
  return { ts: sorted.map((s) => s.ts), fields: out };
}

export const SERIES_FIELDS = [
  "cpuPct",
  "rssMb",
  "heapMb",
  "elP99Ms",
  "elMaxMs",
  "gcMaxMs",
  "appview.writeTxMaxMs",
  "appview.commitMaxMs",
  "tmdbCache.writeMaxMs",
  "backdrop.stepMaxMs",
  "d.backdrop.stepMs",
  "d.backdrop.jobs",
  "dbMb",
  "d.jetstream.messages",
  "d.jetstream.handleMs",
  "d.tmdb.cache.misses",
  "d.pds.write.bsky",
  "d.pds.write.other",
  "d.http.pages.requests",
] as const;

// --- the privacy scan -----------------------------------------------------------

const DID_RE = /did:[a-z0-9]+:/i;
const AT_URI_RE = /at:\/\//i;
const URL_RE = /[a-z][a-z0-9+.-]*:\/\//i;
// A handle / domain: two or more dot-separated labels ending in an
// alphabetic TLD ("alice.bsky.social", "example.com").
const HANDLE_RE = /\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,}\b/i;

/**
 * Everything in `value` that looks like an identifier: a key outside the
 * fixed lists (sample `d`/`g`/`gmax` maps), any string leaf shaped like a
 * DID, at:// URI, URL or handle. Empty means clean. Used by the check and by
 * the sampler itself, which refuses to store a sample that fails it.
 */
export function findIdentifiers(value: unknown, path = "$"): string[] {
  const found: string[] = [];
  const visit = (v: unknown, p: string, keyed: boolean) => {
    if (typeof v === "string") {
      if (DID_RE.test(v) || AT_URI_RE.test(v) || URL_RE.test(v) || HANDLE_RE.test(v)) found.push(`${p}: string`);
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((x, i) => visit(x, `${p}[${i}]`, false));
      return;
    }
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (keyed && !ALLOWED_KEYS.has(k)) found.push(`${p}: key not on the list`);
        if (DID_RE.test(k) || AT_URI_RE.test(k) || URL_RE.test(k)) found.push(`${p}: identifier-shaped key`);
        visit(x, `${p}.${k}`, false);
      }
    }
  };
  if (value && typeof value === "object" && !Array.isArray(value) && "d" in value && "g" in value) {
    // A sample: its maps must use listed keys and hold numbers only.
    const s = value as Record<string, unknown>;
    for (const m of ["d", "g", "gmax"]) {
      const map = s[m];
      if (map === undefined) continue;
      if (!map || typeof map !== "object") {
        found.push(`${path}.${m}: not a map`);
        continue;
      }
      for (const [k, x] of Object.entries(map)) {
        if (!ALLOWED_KEYS.has(k)) found.push(`${path}.${m}: key not on the list`);
        if (typeof x !== "number") found.push(`${path}.${m}: non-number value`);
      }
    }
    for (const [k, x] of Object.entries(s)) {
      if (k === "d" || k === "g" || k === "gmax") continue;
      visit(x, `${path}.${k}`, false);
    }
    return found;
  }
  visit(value, path, false);
  return found;
}
