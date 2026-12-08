/**
 * GET /api/metrics, minus the framework: who may read it (./auth.ts) and
 * what it answers. The route (src/app/api/metrics/route.ts) passes in the
 * request's Authorization header, the session's DID and the sampler;
 * scripts/metrics-check.ts calls this directly. Relative imports only.
 *
 *   ?hours=24          the period (default 24; at most 180 days)
 *   ?res=5m|1h         series resolution (default: 5m up to 48 h, else 1h)
 *   ?summary=1         only the digest for the period (./core.ts summarize)
 *   ?samples=1         also the full samples of the period (5m only, ≤ 48 h)
 *
 * Anyone but the owner or the token holder gets a bare 404.
 */
import { metricsAccess } from "./auth.ts";
import { DAY, HOUR, SERIES_FIELDS, compactSeries, rollupHourly, summarize, type Sample } from "./core.ts";
import type { Sampler } from "./sampler.ts";
import { RETAIN_1H_MS, RETAIN_5M_MS } from "./store.ts";

export interface MetricsRequest {
  authorization: string | null;
  sessionDid: string | null | undefined;
  ownerDid: string;
  token: string | null | undefined;
  searchParams: URLSearchParams;
  sampler: Sampler | null;
  disabledReason?: string | null;
  history?: "disk" | "memory";
  now?: number;
}

export interface MetricsAnswer {
  status: number;
  body: unknown;
}

const MAX_HOURS = RETAIN_1H_MS / HOUR;

export function periodSamples(sampler: Sampler, since: number, res: "5m" | "1h"): Sample[] {
  const fine = sampler.samples(since, "5m");
  if (res === "5m") return fine;
  // Stored hours (older than 30 days) plus the recent 5-minute rows, rolled up.
  return [...sampler.samples(since, "1h"), ...rollupHourly(fine)].sort((a, b) => a.ts - b.ts);
}

export function metricsAnswer(req: MetricsRequest): MetricsAnswer {
  const access = metricsAccess({
    authorization: req.authorization,
    sessionDid: req.sessionDid,
    ownerDid: req.ownerDid,
    token: req.token,
  });
  if (!access) return { status: 404, body: "Not Found" };
  const sampler = req.sampler;
  if (!sampler) return { status: 503, body: { error: "metrics are off", reason: req.disabledReason ?? "not started" } };

  const now = req.now ?? Date.now();
  const p = req.searchParams;
  const rawHours = Number(p.get("hours") ?? "24");
  const hours = Number.isFinite(rawHours) && rawHours > 0 ? Math.min(rawHours, MAX_HOURS) : 24;
  const since = now - hours * HOUR;
  const resParam = p.get("res");
  const res: "5m" | "1h" = resParam === "5m" || resParam === "1h" ? resParam : hours > 48 ? "1h" : "5m";
  const samples = periodSamples(sampler, since, res);

  if (p.get("summary") === "1") {
    // Every stored row of the period at its finest: hours past 30 days, 5 minutes after.
    const all = [...sampler.samples(since, "1h"), ...sampler.samples(since, "5m")];
    return { status: 200, body: { generatedAt: now, periodHours: hours, ...summarize(all) } };
  }

  const cur = sampler.current();
  const latest = sampler.latest();
  const body: Record<string, unknown> = {
    generatedAt: now,
    access,
    intervalSeconds: sampler.intervalMs / 1000,
    history: req.history ?? "memory",
    retention: { fiveMinuteDays: RETAIN_5M_MS / DAY, hourlyDays: RETAIN_1H_MS / DAY },
    current: {
      totalsSinceStart: cur.totals,
      sinceLastSample: cur.sinceLastSample,
      sinceLastSampleSeconds: Math.round(cur.sinceLastSampleMs / 1000),
    },
    latest,
    period: { hours, res, samples: samples.length },
    series: compactSeries(samples, SERIES_FIELDS),
  };
  if (p.get("samples") === "1" && res === "5m" && hours <= 48) body.samples = samples;
  return { status: 200, body };
}
