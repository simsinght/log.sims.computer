/**
 * Resource metrics, wired into the server: the sampler (./sampler.ts) with the
 * app's gauges (appview file + rows, TMDB cache, accounts, Jetstream,
 * imports), the HTTP route-group counters, and what /api/metrics and
 * /api/healthz read. Started from src/instrumentation.ts; one instance per
 * process (globalThis), like the appview.
 *
 * HTTP: Node's own `http.server.request.start` / `http.server.response.finish`
 * diagnostics channels, so every response (pages, API routes, static files,
 * the middleware's 401s and redirects) is counted in one place without
 * wrapping a route. Only the path's route group is kept.
 *
 * Off with TVLOG_METRICS=off. TVLOG_METRICS_INTERVAL_S overrides the
 * 5-minute interval (testing). Never throws into a caller.
 */
import fs from "node:fs";
import path from "node:path";
import diagnostics from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir, openKeyValueMap } from "@/lib/durableStore";
import { appviewRuntime, getStore } from "@/lib/appview/service";
import { friendsGauges } from "@/lib/friends/server";
import { tmdbCacheHealth } from "@/lib/tmdb";
import { tiersHealth } from "@/lib/tiers/server";
import { importQueueHealth, importsRunning } from "@/lib/import/job";
import { oauthSessionCount, setSessionBackend } from "@/lib/atproto/oauth-store";
import { passwordSessionCount } from "@/lib/atproto/passwordTokens";
import { pickQueueHealth } from "@/lib/pickQueue";
import { recordHttp } from "./counters";
import { DEFAULT_INTERVAL_MS, createSampler, type Sampler } from "./sampler";
import { openOrRecreateMetricsStore, type MetricsStore } from "./store";
import { singleton } from "@/lib/singleton";
import { metricsIntervalMs, metricsOff } from "@/lib/config";

const MB = 1024 * 1024;
const DB_FILE = "metrics.sqlite";

interface MetricsGlobal {
  sampler: Sampler | null;
  store: MetricsStore | null;
  started: boolean;
  http: boolean;
  disabledReason: string | null;
}
const S: MetricsGlobal = singleton("__tvlogMetrics", () => ({
  sampler: null,
  store: null,
  started: false,
  http: false,
  disabledReason: null,
}));

function log(msg: string, fields?: Record<string, unknown>): void {
  if (fields) console.info(`[metrics] ${msg}`, fields);
  else console.info(`[metrics] ${msg}`);
}

function fileMb(file: string): number | null {
  try {
    return fs.statSync(file).size / MB;
  } catch {
    return null;
  }
}

/** The TMDB cache's own cumulative counters, under listed names. */
function foldedTotals(): Record<string, number> {
  const t = tmdbCacheHealth();
  return {
    "tmdb.cache.memoryHits": t.hits.memory,
    "tmdb.cache.diskHits": t.hits.disk,
    "tmdb.cache.misses": t.misses,
    "tmdb.cache.staleServed": t.staleServed.revalidating + t.staleServed.onError,
    "tmdb.cache.backgroundRefreshes": t.backgroundRefreshes,
    "tmdb.cache.notAdmitted": t.notAdmitted,
  };
}

/** Sizes and counts only. Each part is independent: one failing leaves the rest. */
function appGauges(): Record<string, number | null | undefined> {
  const out: Record<string, number | null | undefined> = {};
  const part = (fn: () => void) => {
    try {
      fn();
    } catch {
      // left out of this sample
    }
  };
  const dir = dataDir();
  part(() => {
    const store = getStore();
    if (!store) return;
    out.dbMb = fileMb(store.file);
    out.dbWalMb = fileMb(`${store.file}-wal`) ?? 0;
    // Counted by the checkpoint worker: the last result (none yet: left out).
    const rows = store.tableCountsSoon();
    if (!rows) return;
    out["rows.accounts"] = rows.accounts;
    out["rows.records"] = rows.records;
    out["rows.watches"] = rows.watches;
    out["rows.listItems"] = rows.listItems;
    out["rows.lists"] = rows.lists;
    out["rows.privateNotes"] = rows.privateNotes;
    out["rows.favorites"] = rows.favorites;
    out["rows.ratings"] = rows.ratings;
    out["rows.follows"] = rows.follows;
    out["accounts.indexed"] = rows.accounts;
  });
  part(() => {
    if (!dir) return;
    const f = path.join(dir, "tmdb-cache.sqlite");
    const main = fileMb(f);
    if (main !== null) out.tmdbCacheMb = main + (fileMb(`${f}-wal`) ?? 0);
  });
  part(() => {
    if (S.store) out.metricsDbMb = S.store.bytes() / MB;
  });
  part(() => {
    const js = appviewRuntime().jetstream;
    out["jetstream.open"] = js?.state === "open" ? 1 : 0;
    out["jetstream.dids"] = js?.dids ?? 0;
  });
  part(() => {
    Object.assign(out, friendsGauges());
  });
  part(() => {
    const t = tiersHealth();
    out["accounts.friendsCached"] = t.friendsCached;
    out["accounts.guests"] = t.guestsSignedIn;
    out["accounts.testGuests"] = t.testGuestsSignedIn;
  });
  part(() => {
    out["accounts.sessions"] = oauthSessionCount() + passwordSessionCount();
  });
  part(() => {
    const q = importQueueHealth();
    out["imports.running"] = importsRunning();
    out["imports.guestRunning"] = q.guestImportsRunning;
    out["imports.guestQueued"] = q.guestImportsQueued;
  });
  part(() => {
    const q = pickQueueHealth();
    out["backdrop.running"] = q.running ? 1 : 0;
    out["backdrop.waiting"] = q.waiting;
  });
  return out;
}

// --- HTTP ----------------------------------------------------------------------

const httpStarts = new WeakMap<object, number>();

function startHttp(): void {
  if (S.http) return;
  S.http = true;
  try {
    diagnostics.subscribe("http.server.request.start", (msg) => {
      const m = msg as { response?: ServerResponse };
      if (m.response) httpStarts.set(m.response, performance.now());
    });
    diagnostics.subscribe("http.server.response.finish", (msg) => {
      try {
        const m = msg as { request?: IncomingMessage; response?: ServerResponse };
        const res = m.response;
        if (!res) return;
        const started = httpStarts.get(res);
        httpStarts.delete(res);
        recordHttp(m.request?.url ?? "/", res.statusCode, started === undefined ? undefined : performance.now() - started);
      } catch {
        // never into a response
      }
    });
  } catch (err) {
    log("http counters unavailable", { error: (err as { name?: string })?.name ?? "unknown" });
  }
}

// --- start ---------------------------------------------------------------------

function intervalMs(): number {
  return metricsIntervalMs(DEFAULT_INTERVAL_MS);
}

/** Server start (instrumentation.ts): open the history, start sampling. Idempotent. */
export function startMetrics(): void {
  if (S.started) return;
  S.started = true;
  try {
    if (metricsOff()) {
      S.disabledReason = "TVLOG_METRICS=off";
      return;
    }
    // The OAuth session map, as src/lib/atproto/oauth.ts installs it (the
    // first install wins and both share it), so the session count is right
    // before anyone has signed in since the restart.
    setSessionBackend(() => openKeyValueMap("oauth-sessions"));
    const dir = dataDir();
    if (dir) {
      try {
        const { store, recreated } = openOrRecreateMetricsStore(path.join(dir, DB_FILE));
        S.store = store;
        if (recreated) log("history file replaced (it would not open)");
      } catch (err) {
        S.store = null;
        log("history file failed to open; samples kept in memory only", {
          error: (err as { code?: string; name?: string })?.code ?? (err as { name?: string })?.name ?? "unknown",
        });
      }
    }
    startHttp();
    S.sampler = createSampler({
      store: S.store,
      intervalMs: intervalMs(),
      foldedTotals,
      appGauges,
      log: (m, f) => log(m, f),
    });
    S.sampler.start();
    log("sampling", { everySeconds: S.sampler.intervalMs / 1000, history: S.store ? "disk" : "memory" });
  } catch (err) {
    S.disabledReason = "failed to start";
    log("failed to start", { error: (err as { name?: string })?.name ?? "unknown" });
  }
}

export function metricsSampler(): Sampler | null {
  return S.sampler;
}

export function metricsDisabledReason(): string | null {
  return S.sampler ? null : (S.disabledReason ?? "not started");
}

export function metricsHistory(): "disk" | "memory" {
  return S.store ? "disk" : "memory";
}

// --- healthz ---------------------------------------------------------------------

const r1 = (n: number | null | undefined) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n * 10) / 10 : null);

/**
 * The public part, for /api/healthz: seven numbers and nothing else. Memory is
 * read now; the rest comes from the last sample (null before the first one).
 */
export function resourcesHealth(): {
  rssMb: number | null;
  heapMb: number | null;
  cpuPercent: number | null;
  eventLoopP99Ms: number | null;
  elMaxMs: number | null;
  dbMb: number | null;
  jetstreamMsgsPerMin: number | null;
} {
  let rssMb: number | null = null;
  let heapMb: number | null = null;
  try {
    const m = process.memoryUsage();
    rssMb = r1(m.rss / MB);
    heapMb = r1(m.heapUsed / MB);
  } catch {
    // leave null
  }
  const last = S.sampler?.latest() ?? null;
  const minutes = last ? last.periodMs / 60_000 : 0;
  return {
    rssMb,
    heapMb,
    cpuPercent: r1(last?.g.cpuPct),
    eventLoopP99Ms: r1(last?.g.elP99Ms),
    elMaxMs: r1(last?.g.elMaxMs),
    dbMb: r1(last?.g.dbMb),
    jetstreamMsgsPerMin: last && minutes > 0 ? r1((last.d["jetstream.messages"] ?? 0) / minutes) : null,
  };
}
