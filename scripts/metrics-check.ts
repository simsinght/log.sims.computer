/**
 * Standalone checks for the resource metrics (src/lib/metrics): counter
 * arithmetic and the classifiers, delta sampling, retention (5-minute rows
 * rolled up into hours after 30 days, hours dropped after 180), the sampler
 * surviving failures (and never keeping the process alive), the summary
 * digest, who may read /api/metrics (owner session, bearer token, everyone
 * else 404), and a privacy scan of a sample produced by REAL instrumented
 * code paths (the PDS write/read seam, the appview store, the Jetstream
 * client with a fake socket, TMDB kind/HTTP group classifiers) fed with
 * DIDs, handles, at:// URIs, titles and note text.
 *
 * No test framework, no network. Run with `node scripts/metrics-check.ts`
 * (Node >= 22.18). Exits non-zero on any failed check.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  COUNTERS,
  addMsSince,
  count,
  counterTotals,
  hostClass,
  httpGroup,
  msStart,
  peak,
  recordHttp,
  resetCounters,
  takePeaks,
  type MsStart,
  tmdbKind,
} from "../src/lib/metrics/counters.ts";
import {
  DAY,
  HOUR,
  MINUTE,
  counterDeltas,
  findIdentifiers,
  mergeSamples,
  rollupHourly,
  SERIES_FIELDS,
  compactSeries,
  summarize,
  type Sample,
} from "../src/lib/metrics/core.ts";
import { RETAIN_1H_MS, RETAIN_5M_MS, openMetricsStore, type MetricsStore } from "../src/lib/metrics/store.ts";
import { createSampler } from "../src/lib/metrics/sampler.ts";
import { MIN_TOKEN_LENGTH, bearerFrom, metricsAccess, safeEqual } from "../src/lib/metrics/auth.ts";
import { metricsAnswer } from "../src/lib/metrics/api.ts";
import { isPublicPath } from "../src/lib/authGate.ts";
import { PUBLIC_REPO, createRecord, getRecord, listRecords, putRecord } from "../src/lib/atproto/write.ts";
import { openStore } from "../src/lib/appview/store.ts";
import { createJetstream } from "../src/lib/appview/jetstream.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const OWNER = "did:plc:ownerowner0000000000000";
const OTHER = "did:plc:someoneelse00000000000";
const TOKEN = "s3cret-operator-token-0123456789";

function fakeProcess() {
  return () => ({ rssMb: 210.5, heapMb: 80.25, cpuPct: 0.4, elP50Ms: 10.2, elP99Ms: 21.7, elMaxMs: 40.1, uptimeS: 100 });
}

// --- 1. counters and classifiers -----------------------------------------------

console.log("counters: arithmetic and classes");
{
  resetCounters();
  count("jetstream.messages");
  count("jetstream.messages", 4);
  count("jetstream.bytes", 1024);
  count("pds.writePoints", 3);
  count("pds.writePoints", 2);
  // An unknown name is dropped at runtime (the type forbids it too).
  count("did:plc:abc" as never, 1);
  count("jetstream.messages", Number.NaN);
  const t0 = (msStart() - 12) as MsStart;
  addMsSince("jetstream.handleMs", t0);
  const t = counterTotals();
  check("count adds", t["jetstream.messages"] === 5, t["jetstream.messages"]);
  check("count adds n", t["pds.writePoints"] === 5);
  check("unknown name dropped", !("did:plc:abc" in t));
  check("NaN ignored", t["jetstream.messages"] === 5);
  check("addMsSince adds elapsed ms", t["jetstream.handleMs"] >= 12 && t["jetstream.handleMs"] < 1000, t["jetstream.handleMs"]);
  check("every listed counter starts at a number", COUNTERS.every((n) => typeof t[n] === "number"));
  check("totals are a copy", (() => {
    t["jetstream.messages"] = 999;
    return counterTotals()["jetstream.messages"] === 5;
  })());

  check("host: bsky.social is bsky", hostClass("bsky.social") === "bsky");
  check("host: *.host.bsky.network is bsky", hostClass("morel.us-east.host.bsky.network") === "bsky");
  check("host: self-hosted is other", hostClass("pds.example.com") === "other");
  check("host: unknown is other", hostClass(null) === "other");

  check("tmdb: show", tmdbKind("/tv/1396") === "show");
  check("tmdb: season", tmdbKind("/tv/1396/season/2") === "season");
  check("tmdb: episode", tmdbKind("/tv/1396/season/2/episode/3") === "episode");
  check("tmdb: episode credits", tmdbKind("/tv/1396/season/2/episode/3?append_to_response=credits") === "episode");
  check("tmdb: aggregate credits", tmdbKind("/tv/1396/aggregate_credits") === "credits");
  check("tmdb: credit", tmdbKind("/credit/52542282760ee313280017f9") === "credits");
  check("tmdb: person", tmdbKind("/person/17419?append_to_response=combined_credits") === "person");
  check("tmdb: search", tmdbKind("/search/tv") === "search");
  check("tmdb: trending", tmdbKind("/trending/tv/week") === "trending");
  check("tmdb: movie", tmdbKind("/movie/603") === "movie");

  check("http: page", httpGroup("/show/1396") === "pages");
  check("http: home", httpGroup("/") === "pages");
  check("http: profile with a handle is a page", httpGroup("/profile/alice.bsky.social") === "pages");
  check("http: next static", httpGroup("/_next/static/chunks/a.js") === "next_static");
  check("http: image optimizer", httpGroup("/_next/image") === "image");
  check("http: og cards", httpGroup("/og/show/1396.jpg") === "og" && httpGroup("/og/note/did:plc:x/3k/abc.jpg") === "og");
  check("http: public files", httpGroup("/icons/icon-192.png") === "static" && httpGroup("/sw.js") === "static");
  check("http: icon", httpGroup("/icon.svg") === "static");
  check("http: api/log", httpGroup("/api/log") === "api_log" && httpGroup("/api/log/watch") === "api_log");
  check("http: api/import", httpGroup("/api/import") === "api_import" && httpGroup("/api/import/status") === "api_import");
  check("http: api/auth", httpGroup("/api/auth/callback") === "api_auth");
  check("http: api other", httpGroup("/api/healthz") === "api_other" && httpGroup("/api/metrics") === "api_other");
  check("http: /apiary is a page", httpGroup("/apiary") === "pages");
}

// --- 2. delta sampling ------------------------------------------------------------

console.log("sampler: deltas since the last sample");
{
  resetCounters();
  let clock = Date.UTC(2026, 11, 7, 12, 0, 0);
  const store = openMetricsStore(":memory:");
  let folded = 0;
  const sampler = createSampler({
    store,
    timer: false,
    now: () => clock,
    processGauges: fakeProcess(),
    foldedTotals: () => ({ "tmdb.cache.memoryHits": folded }),
    appGauges: () => ({ dbMb: 12.345, "rows.records": 4000, "accounts.sessions": 3 }),
  });
  count("jetstream.messages", 10);
  folded = 7;
  clock += 5 * MINUTE;
  const s1 = sampler.tick();
  check("first sample", !!s1 && s1.d["jetstream.messages"] === 10 && s1.d["tmdb.cache.memoryHits"] === 7, s1?.d);
  check("first sample period", s1?.periodMs === 5 * MINUTE);
  check("gauges kept, rounded", s1?.g.dbMb === 12.35 && s1?.g["rows.records"] === 4000 && s1?.g.cpuPct === 0.4, s1?.g);
  count("jetstream.messages", 3);
  count("pds.read.bsky", 2);
  folded = 9;
  clock += 5 * MINUTE;
  const s2 = sampler.tick();
  check("second sample: only the delta", s2?.d["jetstream.messages"] === 3 && s2?.d["pds.read.bsky"] === 2 && s2?.d["tmdb.cache.memoryHits"] === 2, s2?.d);
  check("zero deltas left out", s2 !== null && !("pds.write.bsky" in s2.d));
  clock += 5 * MINUTE;
  const s3 = sampler.tick();
  check("quiet period: no message delta", s3 !== null && !("jetstream.messages" in s3.d), s3?.d);
  check("sampler counted its own samples", (s3?.d["metrics.samples"] ?? 0) >= 1, s3?.d);
  check("three rows stored", store.count("5m") === 3);
  check("latest is the third", sampler.latest()?.ts === clock);
  const cur = sampler.current();
  count("jetstream.messages", 4);
  const cur2 = sampler.current();
  check("current: delta since the last sample", (cur2.sinceLastSample["jetstream.messages"] ?? 0) === 4 && !("jetstream.messages" in cur.sinceLastSample), cur2.sinceLastSample);
  check("current: totals since start", cur2.totals["jetstream.messages"] === 17, cur2.totals["jetstream.messages"]);
  check("counterDeltas: a counter that went down counts from zero", counterDeltas({ "jetstream.messages": 50 }, { "jetstream.messages": 4 })["jetstream.messages"] === 4);
}

// --- 3. retention --------------------------------------------------------------------

function synth(ts: number, msgs: number, rss: number, res: "5m" | "1h" = "5m"): Sample {
  return { v: 1, ts, periodMs: res === "5m" ? 5 * MINUTE : HOUR, res, d: { "jetstream.messages": msgs }, g: { rssMb: rss, dbMb: 10 } };
}

console.log("retention: 30 days of 5-minute rows, then hours for 180 days");
{
  const store = openMetricsStore(":memory:");
  const now = Date.UTC(2026, 11, 7, 12, 0, 0);
  // 32 days of 5-minute samples, each with 1 message; RSS 100, one spike.
  const start = now - 32 * DAY;
  let n5 = 0;
  for (let ts = start + 5 * MINUTE; ts <= now; ts += 5 * MINUTE) {
    store.insert(synth(ts, 1, ts === start + 30 * MINUTE ? 400 : 100));
    n5++;
  }
  // An hourly row from 200 days ago (past retention) and one from 100 days ago.
  store.insert(synth(Math.floor((now - 200 * DAY) / HOUR) * HOUR, 5, 90, "1h"));
  store.insert(synth(Math.floor((now - 100 * DAY) / HOUR) * HOUR, 5, 90, "1h"));
  const totalBefore = store.range("5m", 0).reduce((a, s) => a + (s.d["jetstream.messages"] ?? 0), 0);
  const r = store.prune(now);
  const left5 = store.range("5m", 0);
  const hours = store.range("1h", 0);
  const cutoff = Math.floor((now - RETAIN_5M_MS) / HOUR) * HOUR;
  check("5-minute rows older than 30 days gone", left5.every((s) => s.ts > cutoff) && left5.length > 0, { left: left5.length });
  check("hourly row past 180 days dropped", hours.every((s) => s.ts > now - RETAIN_1H_MS) && r.hoursDropped === 1, r);
  const rolled = hours.filter((s) => s.ts > now - 100 * DAY + HOUR);
  check("about two days of hours written", rolled.length === r.hoursWritten && r.hoursWritten >= 47 && r.hoursWritten <= 49, r);
  check("each full hour sums 12 samples", rolled.slice(1).every((s) => s.d["jetstream.messages"] === 12 && s.periodMs === HOUR), rolled.slice(0, 3));
  const totalAfter = left5.reduce((a, s) => a + (s.d["jetstream.messages"] ?? 0), 0) + rolled.reduce((a, s) => a + (s.d["jetstream.messages"] ?? 0), 0);
  check("no message lost in the roll-up", totalAfter === totalBefore, { totalBefore, totalAfter, n5 });
  check("the hour keeps the RSS peak", rolled.some((s) => s.gmax?.rssMb === 400 && s.g.rssMb < 400), rolled.slice(0, 1));
  const again = store.prune(now);
  check("a second prune is a no-op", again.rolledUp === 0 && again.hoursWritten === 0 && again.hoursDropped === 0, again);
  const merged = mergeSamples([synth(1, 2, 100), synth(2, 3, 300)]);
  check("merge: deltas summed, gauges averaged, peak kept", merged?.d["jetstream.messages"] === 5 && merged.g.rssMb === 200 && merged.gmax?.rssMb === 300, merged);
  const hourly = rollupHourly([synth(HOUR, 1, 1), synth(HOUR + 1, 1, 1), synth(2 * HOUR, 1, 1)]);
  check("rollup: a sample ending on the hour belongs to that hour", hourly.length === 2 && hourly[0].ts === HOUR && hourly[1].ts === 2 * HOUR, hourly.map((h) => h.ts));
}

// --- 4. failure isolation ------------------------------------------------------------

console.log("sampler: failures never escape");
{
  resetCounters();
  let clock = Date.UTC(2026, 11, 7, 12, 0, 0);
  let failWrites = true;
  const mem = openMetricsStore(":memory:");
  const broken: MetricsStore = {
    ...mem,
    insert(s) {
      if (failWrites) throw Object.assign(new Error("disk full"), { code: "ERR_SQLITE_ERROR" });
      mem.insert(s);
    },
  };
  const logs: string[] = [];
  const sampler = createSampler({
    store: broken,
    timer: false,
    now: () => clock,
    processGauges: () => {
      throw new Error("no process");
    },
    foldedTotals: () => {
      throw new Error("no tmdb");
    },
    appGauges: () => {
      throw new Error("db locked");
    },
    log: (m) => logs.push(m),
  });
  count("jetstream.messages", 2);
  clock += 5 * MINUTE;
  let threw = false;
  let s1: Sample | null = null;
  try {
    s1 = sampler.tick();
    sampler.tick();
  } catch {
    threw = true;
  }
  check("tick never throws", !threw);
  check("sample still taken (kept in memory)", s1 !== null && s1.d["jetstream.messages"] === 2, s1);
  check("failed collectors leave their gauges out", s1 !== null && Object.keys(s1.g).length === 0, s1?.g);
  check("write failure counted", counterTotals()["metrics.sampleFailures"] >= 1);
  check("write failure logged once, by code", logs.filter((l) => l.startsWith("sample write failed")).length === 1, logs);
  check("served from memory while the store fails", sampler.samples(0).length === 2);
  failWrites = false;
  clock += 5 * MINUTE;
  const s3 = sampler.tick();
  check("next write goes through", s3 !== null && mem.count("5m") === 1);
  check("its own cost is counted", counterTotals()["metrics.sampleMs"] > 0);

  // The timer is unref'd: a process with a running sampler still exits.
  const probe = `
    import { createSampler } from ${JSON.stringify(path.join(ROOT, "src/lib/metrics/sampler.ts"))};
    const s = createSampler({ store: null, intervalMs: 1000 });
    s.start();
    console.log("started");
  `;
  const t0 = Date.now();
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", probe], { encoding: "utf8", timeout: 10_000 });
  check("process exits with the sampler running", r.status === 0 && r.stdout.includes("started") && Date.now() - t0 < 5000, { status: r.status, err: r.stderr?.slice(0, 300) });
}

// --- 5. the digest ---------------------------------------------------------------------

console.log("summary digest");
{
  const t0 = Date.UTC(2026, 11, 7, 0, 0, 0);
  const samples: Sample[] = [];
  for (let i = 1; i <= 24; i++) {
    samples.push({
      v: 1,
      ts: t0 + i * 5 * MINUTE,
      periodMs: 5 * MINUTE,
      res: "5m",
      d: {
        "jetstream.messages": 60,
        "jetstream.bytes": 60 * 1024,
        "jetstream.handleMs": 600, // 0.2% of 5 minutes
        "jetstream.applied": 2,
        "tmdb.upstream.show": 1,
        "tmdb.upstream.season": 1,
        "tmdb.cache.memoryHits": 15,
        "tmdb.cache.diskHits": 3,
        "tmdb.cache.misses": 2,
        "pds.read.bsky": 4,
        "pds.write.other": 1,
        "pds.writePoints": 3,
        "http.pages.requests": 10,
        "http.pages.ms": 1500,
        "http.api_log.requests": 2,
        "http.api_log.errors": 1,
        "http.api_log.ms": 400,
      },
      g: { cpuPct: i === 12 ? 9 : 0.5, rssMb: i === 20 ? 310 : 250, heapMb: 90, elP99Ms: 20, dbMb: 18 + i * 0.01 },
    });
  }
  const dg = summarize(samples);
  check("2 hours covered", dg.hours === 2 && dg.samples === 24, { hours: dg.hours });
  check("jetstream msgs/min", dg.jetstream.msgsPerMin === 12, dg.jetstream);
  check("jetstream KB/min", dg.jetstream.kbPerMin === 12, dg.jetstream);
  check("jetstream share of wall", Math.abs(dg.jetstream.cpuPct - 0.2) < 1e-9, dg.jetstream.cpuPct);
  check("tmdb upstream/h", dg.tmdb.upstreamPerHour === 24 && dg.tmdb.upstreamByKind.show === 24, dg.tmdb);
  check("tmdb cache hit %", dg.tmdb.cacheHitPct === 90, dg.tmdb.cacheHitPct);
  check("pds per hour", dg.pds.readsPerHour === 48 && dg.pds.writesPerHour === 12 && dg.pds.writes.other === 24, dg.pds);
  check("http groups", dg.http.pages.requests === 240 && dg.http.pages.avgMs === 150 && dg.http.api_log.errors === 24, dg.http);
  check("rss peak", dg.process.rssMbPeak === 310, dg.process);
  check("cpu peak and average", dg.process.cpuPctPeak === 9 && dg.process.cpuPctAvg !== null && dg.process.cpuPctAvg < 1, dg.process);
  check("db growth per day", dg.db.mbPerDay !== null && Math.abs(dg.db.mbPerDay - 0.23 * 24 / (115 / 60)) < 0.05, dg.db);
  check("top consumer is page rendering", dg.topConsumers[0]?.name === "http pages", dg.topConsumers);
  check("lines read like the brief", dg.lines.some((l) => l.startsWith("jetstream: 12 msgs/min")) && dg.lines.some((l) => l.includes("90% cache hits")) && dg.lines.some((l) => l.includes("310 MB peak")), dg.lines);
  check("empty period", summarize([]).lines[0] === "no samples in this period");
  const hourly = rollupHourly(samples);
  const dh = summarize(hourly);
  check("same digest from hourly roll-ups", dh.jetstream.msgsPerMin === 12 && dh.process.rssMbPeak === 310 && dh.process.cpuPctPeak === 9, { j: dh.jetstream, p: dh.process });
}

// --- 5b. stalls and peaks: what made today's stall visible ---------------------------

console.log("stalls and peaks: event-loop max, per-group slow responses, write-tx peak");
/** The current peaks without starting them again. */
function takePeaksPeek(): Record<string, number> {
  const p = takePeaks();
  for (const [k, v] of Object.entries(p)) peak(k as Parameters<typeof peak>[0], v);
  return p;
}
{
  resetCounters();
  // A wall-clock start (Date.now()) is refused, not added as a huge negative.
  addMsSince("replies.threadMs", Date.now() as MsStart);
  const bad = counterTotals();
  check("addMsSince: a Date.now() start is dropped", bad["replies.threadMs"] === 0 && bad["metrics.badStarts"] === 1, {
    ms: bad["replies.threadMs"],
    bad: bad["metrics.badStarts"],
  });
  const st = msStart();
  addMsSince("replies.threadMs", st);
  check("addMsSince: an msStart() start adds >= 0", counterTotals()["replies.threadMs"] >= 0);

  // HTTP: slow count and the per-sample max, per group.
  recordHttp("/show/1?x=1", 200, 120);
  recordHttp("/show/2", 200, 1800);
  recordHttp("/_next/image?url=x&w=1200&q=75", 200, 1400);
  recordHttp("/og/show/1.jpg", 500, 3100);
  recordHttp("/_next/static/chunks/a.js", 200, undefined);
  const t = counterTotals();
  check("http: slow counted per group", t["http.pages.slow"] === 1 && t["http.image.slow"] === 1 && t["http.og.slow"] === 1, t);
  check("http: og 5xx counted", t["http.og.errors"] === 1 && t["http.og.requests"] === 1);
  check("http: a response without a start is counted, not timed", t["http.next_static.requests"] === 1 && t["http.next_static.ms"] === 0);
  check("http: the first response per group is kept once", takePeaksPeek()["http.pages.firstMs"] === 120 && takePeaksPeek()["http.og.firstMs"] === 3100, takePeaksPeek());
  peak("startup.appviewMs", 12);
  peak("jetstream.handleMaxMs", 67);
  peak("appview.writeTxMaxMs", 40);
  peak("appview.writeTxMaxMs", 2600);
  peak("appview.writeTxMaxMs", 10);
  // The backdrop picker: jobs, summed step time, the longest step.
  count("backdrop.jobs", 2);
  count("backdrop.jobMs", 9000);
  count("backdrop.stepMs", 3000);
  peak("backdrop.stepMaxMs", 45);
  peak("backdrop.stepMaxMs", 310);

  let clock = Date.UTC(2026, 11, 7, 12, 0, 0);
  let elMax = 30;
  const sampler = createSampler({
    store: null,
    timer: false,
    now: () => clock,
    processGauges: () => ({ elP99Ms: 4, elMaxMs: elMax }),
  });
  clock += 5 * MINUTE;
  elMax = 3400;
  const s1 = sampler.tick();
  check("sample: per-group max as gauges", s1?.g["http.pages.maxMs"] === 1800 && s1?.g["http.og.maxMs"] === 3100 && s1?.g["http.image.maxMs"] === 1400, s1?.g);
  check("sample: longest write tx", s1?.g["appview.writeTxMaxMs"] === 2600, s1?.g);
  check("sample: startup step and handler peaks", s1?.g["startup.appviewMs"] === 12 && s1?.g["jetstream.handleMaxMs"] === 67, s1?.g);
  check("sample: picker jobs, step time and longest step", s1?.d["backdrop.jobs"] === 2 && s1?.d["backdrop.stepMs"] === 3000 && s1?.g["backdrop.stepMaxMs"] === 310, { d: s1?.d, g: s1?.g });
  check("sample: a stall over 250 ms counted in this sample", s1?.d["metrics.eventLoopStalls"] === 1, s1?.d);
  check("sample: slow deltas", s1?.d["http.pages.slow"] === 1 && s1?.d["http.og.slow"] === 1, s1?.d);
  check("sample passes the privacy scan", s1 !== null && findIdentifiers(s1).length === 0, s1 && findIdentifiers(s1));
  clock += 5 * MINUTE;
  elMax = 20;
  const s2 = sampler.tick();
  recordHttp("/show/9", 200, 50);
  check("http: a later first response of a group already seen is not kept", !("http.pages.firstMs" in takePeaksPeek()));
  takePeaks();
  check("peaks start again after a sample", s2 !== null && !("http.pages.maxMs" in s2.g) && !("appview.writeTxMaxMs" in s2.g), s2?.g);
  check("no stall: not counted", s2 !== null && !("metrics.eventLoopStalls" in s2.d), s2?.d);
  check("takePeaks empty after the sample", Object.keys(takePeaks()).length === 0);

  const dg = summarize([s1!, s2!]);
  check("digest: event-loop max peak", dg.process.eventLoopMaxMsPeak === 3400 && dg.process.eventLoopStalls === 1, dg.process);
  check("digest: event-loop max line", dg.lines.some((l) => l.startsWith("event-loop max peak: 3400 ms; 1 samples with a stall over 250 ms")), dg.lines);
  check("digest: http max and slow", dg.http.og?.maxMs === 3100 && dg.http.og?.slow === 1 && dg.lines.some((l) => l.includes("og 1 (1 5xx, 3100 ms avg, 3100 ms max, 1 over 1 s)")), dg.http);
  check("digest: longest write tx", dg.db.writeTxMaxMs === 2600 && dg.lines.some((l) => l.includes("longest 2600 ms")), dg.db);
  check(
    "digest: backdrop picker line",
    dg.backdrop.jobs === 2 && dg.backdrop.stepMaxMs === 310 && dg.lines.some((l) => l.startsWith("backdrop picker: 2 jobs (4500 ms avg), 3000 ms of maths (") && l.includes("longest step 310 ms")),
    dg.lines,
  );
  const hourly = rollupHourly([s1!, s2!]);
  const dh = summarize(hourly);
  check("hourly roll-up keeps the stall and the peak", dh.process.eventLoopMaxMsPeak === 3400 && dh.process.eventLoopStalls === 1, dh.process);
  check("series carries elMaxMs and the write-tx peak", SERIES_FIELDS.includes("elMaxMs" as never) && SERIES_FIELDS.includes("appview.writeTxMaxMs" as never));
  const ser = compactSeries(hourly, SERIES_FIELDS);
  check("hourly series: elMaxMs is the hour's peak, not its mean", ser.fields.elMaxMs?.[0] === 3400, ser.fields.elMaxMs);
  const ser5 = compactSeries([s1!, s2!], SERIES_FIELDS);
  check("5-minute series: elMaxMs per sample", ser5.fields.elMaxMs?.join(",") === "3400,20", ser5.fields.elMaxMs);

  // healthz: the resources section names elMaxMs (source check: the route
  // needs the whole server to load).
  const fs = await import("node:fs");
  const srv = fs.readFileSync(path.join(ROOT, "src/lib/metrics/server.ts"), "utf8");
  check("healthz resources carry elMaxMs", /elMaxMs: r1\(last\?\.g\.elMaxMs\)/.test(srv));
  check("the HTTP hook goes through recordHttp", srv.includes("recordHttp("));
  // Every addMsSince start in src is an msStart() (the type enforces it; this
  // catches a cast).
  const { execFileSync } = await import("node:child_process");
  const casts = execFileSync("grep", ["-rn", "as MsStart", path.join(ROOT, "src")], { encoding: "utf8" }).split("\n").filter(Boolean);
  check("no cast to MsStart in src outside counters.ts", casts.every((l) => l.includes("src/lib/metrics/counters.ts")), casts);
  resetCounters();
}

// --- 6. who may read it ----------------------------------------------------------------

console.log("access: owner session or bearer token, everyone else 404");
{
  const store = openMetricsStore(":memory:");
  let clock = Date.UTC(2026, 11, 7, 12, 0, 0);
  const sampler = createSampler({ store, timer: false, now: () => clock, processGauges: fakeProcess() });
  clock += 5 * MINUTE;
  sampler.tick();
  clock += 5 * MINUTE;
  sampler.tick();
  const ask = (o: { auth?: string | null; did?: string | null; token?: string | null; qs?: string }) =>
    metricsAnswer({
      authorization: o.auth ?? null,
      sessionDid: o.did ?? null,
      ownerDid: OWNER,
      token: o.token ?? null,
      searchParams: new URLSearchParams(o.qs ?? ""),
      sampler,
      now: clock,
    });
  check("signed out, no token: 404", ask({}).status === 404);
  check("non-owner session: 404", ask({ did: OTHER }).status === 404);
  check("non-owner session with token configured but not sent: 404", ask({ did: OTHER, token: TOKEN }).status === 404);
  check("owner session: 200", ask({ did: OWNER }).status === 200);
  check("token unset: bearer refused (404)", ask({ auth: `Bearer ${TOKEN}` }).status === 404);
  check("token unset: even an empty bearer refused", ask({ auth: "Bearer ", token: "" }).status === 404);
  check("wrong token: 404", ask({ auth: "Bearer not-the-token-0123456789", token: TOKEN }).status === 404);
  check("right token, wrong scheme: 404", ask({ auth: `Basic ${TOKEN}`, token: TOKEN }).status === 404);
  check("right token: 200", ask({ auth: `Bearer ${TOKEN}`, token: TOKEN }).status === 200);
  check("right token, lower-case scheme: 200", ask({ auth: `bearer ${TOKEN}`, token: TOKEN }).status === 200);
  const short = "short-token";
  check("a too-short configured token disables the path", short.length < MIN_TOKEN_LENGTH && ask({ auth: `Bearer ${short}`, token: short }).status === 404);
  check("token prefix is not enough", ask({ auth: `Bearer ${TOKEN.slice(0, -1)}`, token: TOKEN }).status === 404);
  check("non-owner with right token: 200 (the token is the credential)", ask({ did: OTHER, auth: `Bearer ${TOKEN}`, token: TOKEN }).status === 200);
  check("404 body says nothing", ask({}).body === "Not Found");
  check("safeEqual", safeEqual("abc", "abc") && !safeEqual("abc", "abd") && !safeEqual("abc", "abcd"));
  check("bearerFrom", bearerFrom("Bearer xyz") === "xyz" && bearerFrom("Bearer") === null && bearerFrom(null) === null);
  check("metricsAccess names the path", metricsAccess({ authorization: `Bearer ${TOKEN}`, sessionDid: null, ownerDid: OWNER, token: TOKEN }) === "token");
  check("middleware lets the route decide", isPublicPath("/api/metrics"));

  const ok = ask({ did: OWNER, qs: "hours=1" }).body as Record<string, unknown>;
  const series = ok.series as { ts: number[]; fields: Record<string, unknown[]> };
  check("answer: latest, current, series", !!ok.latest && !!ok.current && series.ts.length === 2 && Array.isArray(series.fields.rssMb), Object.keys(ok));
  const sum = ask({ auth: `Bearer ${TOKEN}`, token: TOKEN, qs: "summary=1&hours=24" }).body as { lines?: string[]; samples?: number };
  check("summary form", Array.isArray(sum.lines) && sum.samples === 2, sum);
  const hourly = ask({ did: OWNER, qs: "hours=72" }).body as { period: { res: string } };
  check("long periods default to hourly", hourly.period.res === "1h");
  check("no sampler: 503 for the owner, still 404 for others", metricsAnswer({ authorization: null, sessionDid: OWNER, ownerDid: OWNER, token: null, searchParams: new URLSearchParams(), sampler: null }).status === 503 && metricsAnswer({ authorization: null, sessionDid: OTHER, ownerDid: OWNER, token: null, searchParams: new URLSearchParams(), sampler: null }).status === 404);
}

// --- 7. privacy: a sample from real instrumented activity -------------------------------

console.log("privacy: a sample from instrumented activity holds no identifier");
{
  resetCounters();
  const DID = "did:plc:ragtjsm2j2vknwkz3zp4oxrd";
  const HANDLE = "alice.bsky.social";
  const TITLE = "Severance";
  const NOTE = "loved this with alice.bsky.social — see at://did:plc:ragtjsm2j2vknwkz3zp4oxrd/at.stim.tv.log/3kabc";
  const record = { $type: "at.stim.tv.log", title: TITLE, note: NOTE, tmdbId: "95396", mediaType: "tv", watchedAt: "2026-12-07T12:00:00Z" };

  // The PDS seam (write.ts): reads and writes against a fake Bluesky-hosted agent.
  const stored = new Map<string, unknown>();
  let refuse = false;
  const repo = {
    async createRecord(p: { collection: string; rkey?: string; record: unknown }) {
      if (refuse) throw Object.assign(new Error("Rate Limit Exceeded"), { status: 429, error: "RateLimitExceeded", headers: { "ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) } });
      const rkey = p.rkey ?? "3kabc";
      stored.set(rkey, p.record);
      return { data: { uri: `at://${DID}/${p.collection}/${rkey}`, cid: "bafyreib2rxk3rh6kzwq" }, headers: {} };
    },
    async putRecord(p: { collection: string; rkey: string; record: unknown }) {
      stored.set(p.rkey, p.record);
      return { data: { uri: `at://${DID}/${p.collection}/${p.rkey}`, cid: "bafyreib2rxk3rh6kzwr" }, headers: {} };
    },
    async listRecords(p: { collection: string }) {
      return { data: { records: [...stored.entries()].map(([rkey, value]) => ({ uri: `at://${DID}/${p.collection}/${rkey}`, cid: "bafyx", value })) } };
    },
    async getRecord(p: { rkey: string }) {
      if (!stored.has(p.rkey)) throw Object.assign(new Error("not found"), { error: "RecordNotFound", status: 400 });
      return { data: { uri: `at://${DID}/x/${p.rkey}`, cid: "bafyx", value: stored.get(p.rkey) } };
    },
  };
  const agent = { did: DID, pdsUrl: new URL("https://morel.us-east.host.bsky.network"), com: { atproto: { repo } } } as never;
  await createRecord(agent, PUBLIC_REPO, { repo: DID, collection: "at.stim.tv.log", rkey: "3kabc", record });
  await putRecord(agent, PUBLIC_REPO, { repo: DID, collection: "at.stim.tv.log", rkey: "3kabc", record });
  await listRecords(agent, PUBLIC_REPO, { repo: DID, collection: "at.stim.tv.log" });
  await getRecord(agent, PUBLIC_REPO, { repo: DID, collection: "at.stim.tv.log", rkey: "missing" });
  refuse = true;
  try {
    await createRecord(agent, PUBLIC_REPO, { repo: DID, collection: "at.stim.tv.log", record });
  } catch {
    // expected: rate limited
  }
  const tot = counterTotals();
  check("pds: reads and writes counted by host class", tot["pds.read.bsky"] === 2 && tot["pds.write.bsky"] === 3, { r: tot["pds.read.bsky"], w: tot["pds.write.bsky"] });
  check("pds: a missing record is not a failure", tot["pds.readFailures"] === 0);
  check("pds: the 429 counted", tot["pds.rateLimited"] === 1 && tot["pds.writeFailures"] === 1, tot);
  check("pds: points spent (create 3 + update 2)", tot["pds.writePoints"] === 5, tot["pds.writePoints"]);

  // The appview store, with Jetstream in front of it (fake socket).
  const store = openStore(":memory:");
  store.upsertAccount({ did: DID, handle: HANDLE, pds: "https://morel.us-east.host.bsky.network", routing: "public", diarySpace: null, watchlistSpace: null });
  class FakeSocket {
    static last: FakeSocket | null = null;
    onopen: (() => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number }) => void) | null = null;
    onerror: (() => void) | null = null;
    url: string;
    constructor(url: string) {
      this.url = url;
      FakeSocket.last = this;
    }
    close() {}
  }
  const realWs = (globalThis as { WebSocket?: unknown }).WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeSocket;
  const jet = createJetstream({
    hosts: ["wss://jetstream.invalid"],
    collections: ["at.stim.tv.log"],
    dids: () => [DID],
    loadCursor: () => Date.now() * 1000,
    saveCursor: () => {},
    onEvent: (e) => {
      if (e.kind === "commit" && e.commit.record && e.commit.cid) {
        const r = store.applyUpsert(e.commit.did, e.commit.collection, e.commit.rkey, e.commit.cid, "repo", e.commit.record);
        count(r === "unchanged" ? "jetstream.duplicate" : "jetstream.applied");
      }
    },
    onGap: () => {},
  });
  jet.start();
  const sock = FakeSocket.last!;
  sock.onopen?.();
  const msg = JSON.stringify({
    $type: "message",
    payload: { $type: "network.bsky.jetstream.subscribeEvents#commit", did: DID, seq: 1, time: "2026-12-07T12:00:00.123456Z", operation: "create", collection: "at.stim.tv.log", rkey: "3kabc", rev: "x", cid: "bafyreib2rxk3rh6kzwq", record },
  });
  sock.onmessage?.({ data: msg });
  sock.onmessage?.({ data: msg }); // at-least-once: the same commit again
  sock.onmessage?.({ data: "{not json" });
  jet.stop();
  (globalThis as { WebSocket?: unknown }).WebSocket = realWs;
  const tj = counterTotals();
  check("jetstream: messages, bytes, duplicate, unparseable", tj["jetstream.messages"] === 3 && tj["jetstream.bytes"] > 2 * msg.length - 1 && tj["jetstream.applied"] === 1 && tj["jetstream.duplicate"] === 1 && tj["jetstream.unparseable"] === 1, { m: tj["jetstream.messages"], a: tj["jetstream.applied"], d: tj["jetstream.duplicate"] });
  check("jetstream: handling time and connects counted", tj["jetstream.handleMs"] > 0 && tj["jetstream.connects"] === 1);
  check("appview: write transactions counted", tj["appview.writeTx"] >= 2 && tj["appview.writeTxMs"] > 0, tj["appview.writeTx"]);

  // Classifiers fed identifying input count only classes.
  count(`tmdb.upstream.${tmdbKind(`/search/tv?query=${encodeURIComponent(TITLE)}`)}`);
  count(`http.${httpGroup(`/profile/${HANDLE}`)}.requests`);
  count(`http.${httpGroup(`/api/log/watch?uri=at://${DID}/x/y`)}.requests`);

  const rows = store.tableCounts();
  const sampler = createSampler({
    store: openMetricsStore(":memory:"),
    timer: false,
    appGauges: () => ({ "rows.records": rows.records, "rows.accounts": rows.accounts, "accounts.indexed": rows.accounts, dbMb: 0.1 }),
  });
  const s = sampler.tick();
  const json = JSON.stringify(s);
  check("sample produced", s !== null && (s.d["jetstream.messages"] ?? 0) === 3 && s.d["pds.write.bsky"] === 3, s?.d);
  check("findIdentifiers: clean", s !== null && findIdentifiers(s).length === 0, s && findIdentifiers(s));
  check("no DID", !/did:[a-z0-9]+:/i.test(json));
  check("no at:// or other URI", !/[a-z][a-z0-9+.-]*:\/\//i.test(json));
  check("no handle", !json.includes(HANDLE) && !/[a-z0-9-]+\.bsky\.social/i.test(json));
  check("no title or note text", !json.includes(TITLE) && !json.includes("loved this"));
  check("every value a number", Object.values(s!.d).concat(Object.values(s!.g)).every((v) => typeof v === "number"));
  const digest = JSON.stringify(summarize([s!]));
  check("the digest is clean too", !/did:[a-z0-9]+:|:\/\/|bsky\.social|Severance/i.test(digest));

  // The scan itself catches what it should.
  const bad: Sample = { ...s!, d: { ...s!.d, [DID]: 1 } };
  check("scan: an identifier key is caught", findIdentifiers(bad).length > 0);
  const bad2 = { ...s!, g: { ...s!.g, "rows.records": HANDLE as unknown as number } };
  check("scan: a string value is caught", findIdentifiers(bad2).length > 0);
  check("scan: a handle string anywhere is caught", findIdentifiers({ x: [HANDLE] }).length > 0 && findIdentifiers({ x: `at://${DID}` }).length > 0);
  // The sampler refuses a sample the scan rejects.
  const refusing = createSampler({ store: null, timer: false, processGauges: fakeProcess(), foldedTotals: () => ({ "tmdb.cache.misses": 1 }) });
  check("sampler stores clean samples", refusing.tick() !== null);
}

console.log(failures === 0 ? "\nall metrics checks passed" : `\n${failures} metrics check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
