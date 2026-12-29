/**
 * The resource-metrics sampler: every interval (5 minutes) it takes the
 * counter totals and the gauges, turns them into one Sample (./core.ts) of
 * the deltas since the last one, and writes it to the history (./store.ts).
 * It also owns the process gauges: memory, CPU time (process.cpuUsage deltas
 * as % of one core) and event-loop delay (perf_hooks monitorEventLoopDelay).
 *
 * It must never hurt the app: tick() never throws, a failed collector leaves
 * its gauges out, a failed write is counted and logged (error code only) and
 * the next tick goes on, its timer is unref'd (it never keeps the process
 * alive), and its own cost is counted in `metrics.sampleMs`. The last day of
 * samples is also kept in memory, so the API answers without a data dir.
 *
 * Wiring (app collectors, HTTP, start-up): ./server.ts. Relative imports only.
 */
import { PerformanceObserver, monitorEventLoopDelay, type IntervalHistogram } from "node:perf_hooks";
import { EL_STALL_MS, count, counterTotals, takePeaks } from "./counters.ts";
import { DAY, HOUR, findIdentifiers, makeSample, type Sample } from "./core.ts";
import type { MetricsStore } from "./store.ts";

export const DEFAULT_INTERVAL_MS = 5 * 60_000;
const PRUNE_EVERY_MS = HOUR;
const MEMORY_KEEP_MS = DAY;
const MB = 1024 * 1024;
// The event-loop histogram's sampling timer (ms). Its readings include this
// interval (an idle loop reads ~50 ms), so it is subtracted: what is left is
// the delay, 0 for an idle loop. 50 ms (20 wake-ups a second) rather than
// Node's default 10: measured idle, the timer is most of the metrics' cost.
const EL_RESOLUTION_MS = 50;

export interface SamplerOptions {
  store: MetricsStore | null;
  intervalMs?: number;
  /** Extra cumulative counters (the TMDB cache's own stats). */
  foldedTotals?: () => Record<string, number>;
  /** App gauges (file sizes, rows, accounts, jetstream, imports). */
  appGauges?: () => Record<string, number | null | undefined>;
  now?: () => number;
  /** Process gauges (tests replace them; the default reads the real process). */
  processGauges?: (periodMs: number) => Record<string, number | null | undefined>;
  log?: (msg: string, fields?: Record<string, unknown>) => void;
  /** Start a timer (off in tests, which call tick()). */
  timer?: boolean;
}

function errCode(err: unknown): string {
  const e = err as { code?: string; name?: string; errcode?: number };
  return [e?.name, e?.code, e?.errcode].filter((x) => x !== undefined && x !== "").join(":") || "unknown";
}

/** Memory, CPU and event-loop delay for the process, since the last call. */
export function createProcessGauges() {
  let histogram: IntervalHistogram | null = null;
  try {
    histogram = monitorEventLoopDelay({ resolution: EL_RESOLUTION_MS });
    histogram.enable();
  } catch {
    histogram = null;
  }
  // Garbage-collection pauses: the longest since the last read, and their
  // total (a long GC holds the event loop too; this tells it from our code).
  let gcMax = 0;
  let gcTotal = 0;
  let gcObserver: PerformanceObserver | null = null;
  try {
    gcObserver = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        gcTotal += e.duration;
        if (e.duration > gcMax) gcMax = e.duration;
      }
    });
    gcObserver.observe({ entryTypes: ["gc"] });
  } catch {
    gcObserver = null;
  }
  let lastCpu = process.cpuUsage();
  let lastAt = performance.now();
  return {
    read(): Record<string, number | null> {
      const m = process.memoryUsage();
      const nowMs = performance.now();
      const cpu = process.cpuUsage(lastCpu);
      const wallUs = (nowMs - lastAt) * 1000;
      lastCpu = process.cpuUsage();
      lastAt = nowMs;
      const ns = (v: number) => (Number.isFinite(v) ? Math.max(0, v / 1e6 - EL_RESOLUTION_MS) : null);
      const out: Record<string, number | null> = {
        rssMb: m.rss / MB,
        heapMb: m.heapUsed / MB,
        heapTotalMb: m.heapTotal / MB,
        externalMb: m.external / MB,
        cpuPct: wallUs > 0 ? ((cpu.user + cpu.system) / wallUs) * 100 : null,
        uptimeS: Math.round(process.uptime()),
        elP50Ms: null,
        elP99Ms: null,
        elMaxMs: null,
        gcMaxMs: gcObserver ? gcMax : null,
        gcMs: gcObserver ? gcTotal : null,
      };
      gcMax = 0;
      gcTotal = 0;
      if (histogram && histogram.count > 0) {
        out.elP50Ms = ns(histogram.percentile(50));
        out.elP99Ms = ns(histogram.percentile(99));
        out.elMaxMs = ns(histogram.max);
        histogram.reset();
      }
      return out;
    },
    /**
     * The longest event-loop delay so far (ms, the resolution subtracted),
     * and the histogram started again: the server's start is reported apart
     * (startup.loopMaxMs, instrumentation.ts) from serving (elMaxMs).
     */
    resetLoop(): number | null {
      if (!histogram || histogram.count === 0) return null;
      const max = Math.max(0, histogram.max / 1e6 - EL_RESOLUTION_MS);
      histogram.reset();
      return max;
    },
    stop(): void {
      histogram?.disable();
      gcObserver?.disconnect();
    },
  };
}

export function createSampler(opts: SamplerOptions) {
  const now = opts.now ?? Date.now;
  const intervalMs = Math.max(1000, opts.intervalMs ?? DEFAULT_INTERVAL_MS);
  const log = opts.log ?? (() => {});
  const proc = opts.processGauges ? null : createProcessGauges();
  const readProcess = opts.processGauges ?? (() => proc!.read());
  let prevTotals: Record<string, number> = {};
  let prevAt = now();
  let lastPrune = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  const recent: Sample[] = [];
  let writeErrorLogged = false;

  function totals(): Record<string, number> {
    const t = counterTotals();
    if (opts.foldedTotals) {
      try {
        Object.assign(t, opts.foldedTotals());
      } catch {
        // left out of this sample
      }
    }
    return t;
  }

  function gauges(periodMs: number): Record<string, number | null | undefined> {
    const g: Record<string, number | null | undefined> = {};
    try {
      Object.assign(g, readProcess(periodMs));
    } catch {
      // left out
    }
    try {
      // The largest values since the last sample (HTTP per group, write tx).
      Object.assign(g, takePeaks());
    } catch {
      // left out
    }
    if (opts.appGauges) {
      try {
        Object.assign(g, opts.appGauges());
      } catch (err) {
        log("app gauges failed", { error: errCode(err) });
      }
    }
    return g;
  }

  /** Takes one sample and stores it. Never throws; null if it failed. */
  function tick(): Sample | null {
    const started = performance.now();
    let sample: Sample | null = null;
    try {
      const at = now();
      const periodMs = at - prevAt;
      // Gauges first, so a stall this period is counted in this sample's deltas.
      const g = gauges(periodMs);
      if (typeof g.elMaxMs === "number" && g.elMaxMs > EL_STALL_MS) count("metrics.eventLoopStalls");
      const cur = totals();
      sample = makeSample({ ts: at, periodMs, prevTotals, totals: cur, gauges: g });
      const leaks = findIdentifiers(sample);
      if (leaks.length) {
        // Can't happen with the fixed key lists; refuse rather than store it.
        log("sample refused by the privacy scan", { problems: leaks.length });
        count("metrics.sampleFailures");
        return null;
      }
      prevTotals = cur;
      prevAt = at;
      recent.push(sample);
      while (recent.length && recent[0].ts <= at - MEMORY_KEEP_MS) recent.shift();
      count("metrics.samples");
      if (opts.store) {
        try {
          opts.store.insert(sample);
          writeErrorLogged = false;
          if (at - lastPrune >= PRUNE_EVERY_MS) {
            lastPrune = at;
            opts.store.prune(at);
          }
        } catch (err) {
          count("metrics.sampleFailures");
          if (!writeErrorLogged) log("sample write failed; kept in memory", { error: errCode(err) });
          writeErrorLogged = true;
        }
      }
      return sample;
    } catch (err) {
      count("metrics.sampleFailures");
      log("sample failed", { error: errCode(err) });
      return null;
    } finally {
      count("metrics.sampleMs", performance.now() - started);
    }
  }

  return {
    intervalMs,
    tick,
    start(): void {
      if (timer || opts.timer === false) return;
      timer = setInterval(tick, intervalMs);
      timer.unref?.();
    },
    /** See createProcessGauges().resetLoop. */
    resetLoop(): number | null {
      return proc?.resetLoop() ?? null;
    },
    stop(): void {
      if (timer) clearInterval(timer);
      timer = null;
      proc?.stop();
    },
    /** The latest sample (memory first, then the store), or null. */
    latest(): Sample | null {
      if (recent.length) return recent[recent.length - 1];
      try {
        return opts.store?.latest() ?? null;
      } catch {
        return null;
      }
    },
    /**
     * Samples after `sinceTs`: the store's, plus any of the in-memory day it
     * lacks (writes that failed, or no store at all).
     */
    samples(sinceTs: number, res: "5m" | "1h" = "5m"): Sample[] {
      let stored: Sample[] = [];
      if (opts.store) {
        try {
          stored = opts.store.range(res, sinceTs);
        } catch {
          // memory only
        }
      }
      if (res === "1h") return stored;
      const have = new Set(stored.map((s) => s.ts));
      const missing = recent.filter((s) => s.ts > sinceTs && !have.has(s.ts));
      return missing.length ? [...stored, ...missing].sort((a, b) => a.ts - b.ts) : stored;
    },
    /** Totals since process start and the deltas since the last sample. */
    current(): { totals: Record<string, number>; sinceLastSample: Record<string, number>; sinceLastSampleMs: number } {
      const cur = totals();
      const delta: Record<string, number> = {};
      for (const [k, v] of Object.entries(cur)) {
        const d = v - (prevTotals[k] ?? 0);
        if (d) delta[k] = Math.round(d * 100) / 100;
      }
      const rounded: Record<string, number> = {};
      for (const [k, v] of Object.entries(cur)) if (v) rounded[k] = Math.round(v * 100) / 100;
      return { totals: rounded, sinceLastSample: delta, sinceLastSampleMs: now() - prevAt };
    },
  };
}

export type Sampler = ReturnType<typeof createSampler>;
