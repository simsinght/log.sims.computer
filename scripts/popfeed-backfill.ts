/**
 * The one-shot Popfeed backfill (src/lib/sources/popfeedBackfill.ts) against
 * a data directory whose server is NOT running (a scratch index, a restore,
 * self-hosting before first start). On a running server use its route
 * instead, which shares the server's SQLite connection:
 *   curl -X POST -H "Authorization: Bearer $TVLOG_METRICS_TOKEN" https://<host>/api/admin/popfeed-backfill
 *
 * Run: TVLOG_DATA_DIR=<dir> node scripts/popfeed-backfill.ts [--max N] [--restart] [--profiles]
 *  --max N      stop after N repos (the walk resumes there next time)
 *  --restart    walk again from the start even if a walk finished
 *  --profiles   also fetch the note authors' public profiles (names, avatars)
 *  --measure    also print the longest event-loop block and the slowest page transaction
 *
 * Reads only public, unauthenticated endpoints (the relay, PLC, each
 * account's PDS, the public Bluesky AppView for --profiles) and writes only
 * the index. Prints counts only.
 */
import path from "node:path";
import { openStore } from "../src/lib/appview/store.ts";
import { runPopfeedBackfill } from "../src/lib/sources/popfeedBackfill.ts";
import { deriveProfile } from "../src/lib/friends/feed.ts";

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const maxAt = args.indexOf("--max");
const maxRepos = maxAt >= 0 ? Number(args[maxAt + 1]) : undefined;
const dir = process.env.TVLOG_DATA_DIR;
if (!dir) {
  console.error("TVLOG_DATA_DIR is not set");
  process.exit(2);
}
const RELAY = process.env.TVLOG_RELAY_URL || "https://bsky.network";
const APPVIEW = process.env.TVLOG_FOLLOWS_API || "https://public.api.bsky.app";

async function getJson(url: URL | string): Promise<unknown> {
  const res = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20_000), redirect: "error" });
  if (!res.ok) throw Object.assign(new Error("request failed"), { name: "Http", status: res.status });
  return res.json();
}

async function pdsFor(did: string): Promise<string> {
  const doc = (await getJson(
    did.startsWith("did:plc:") ? `https://plc.directory/${did}` : `https://${decodeURIComponent(did.slice(8))}/.well-known/did.json`,
  )) as { service?: { id?: string; serviceEndpoint?: string }[] };
  const svc = doc.service?.find((s) => typeof s.id === "string" && s.id.endsWith("#atproto_pds"));
  const u = new URL(String(svc?.serviceEndpoint ?? ""));
  if (u.protocol !== "https:") throw Object.assign(new Error("bad pds"), { name: "UnsafeHost" });
  return u.origin;
}

const store = openStore(path.join(dir, "appview.sqlite"));
const { monitorEventLoopDelay } = process.getBuiltinModule("node:perf_hooks");
const loop = monitorEventLoopDelay({ resolution: 10 });
if (flag("--measure")) loop.enable();
let slowestTxMs = 0;
let slowestStateMs = 0;
const measured = Object.assign(Object.create(store) as typeof store, {
  popfeedTx<T>(fn: () => T): T {
    const t = performance.now();
    try {
      return store.popfeedTx(fn);
    } finally {
      slowestTxMs = Math.max(slowestTxMs, performance.now() - t);
    }
  },
  setState(key: string, value: string): void {
    const t = performance.now();
    store.setState(key, value);
    slowestStateMs = Math.max(slowestStateMs, performance.now() - t);
  },
});
const pds = new Map<string, Promise<string>>();
let profileRequests = 0;
const t0 = Date.now();
const totals = await runPopfeedBackfill(
  {
    store: measured,
    async listRepos(collection, cursor) {
      const url = new URL("/xrpc/com.atproto.sync.listReposByCollection", RELAY);
      url.searchParams.set("collection", collection);
      url.searchParams.set("limit", "2000");
      if (cursor) url.searchParams.set("cursor", cursor);
      const body = (await getJson(url)) as { repos?: { did?: unknown }[]; cursor?: unknown };
      return {
        dids: (body.repos ?? []).map((r) => r?.did).filter((d): d is string => typeof d === "string"),
        cursor: typeof body.cursor === "string" && body.cursor ? body.cursor : undefined,
      };
    },
    async listRecords(did, collection, cursor) {
      let extra = 0;
      let host = pds.get(did);
      if (!host) {
        host = pdsFor(did);
        pds.set(did, host);
        extra = 1;
      }
      const url = new URL("/xrpc/com.atproto.repo.listRecords", await host);
      url.searchParams.set("repo", did);
      url.searchParams.set("collection", collection);
      url.searchParams.set("limit", "100");
      if (cursor) url.searchParams.set("cursor", cursor);
      const body = (await getJson(url)) as { records?: { uri?: unknown; cid?: unknown; value?: unknown }[]; cursor?: unknown };
      return {
        records: (body.records ?? []).flatMap((r) => (typeof r?.uri === "string" ? [{ uri: r.uri, cid: typeof r.cid === "string" ? r.cid : "", value: r.value }] : [])),
        cursor: typeof body.cursor === "string" && body.cursor ? body.cursor : undefined,
        extra,
      };
    },
    log: (m, f) => console.log(`[popfeed] backfill ${m}`, f ?? ""),
  },
  { concurrency: 4, pauseMs: 200, restart: flag("--restart"), ...(maxRepos && maxRepos > 0 ? { maxRepos } : {}) },
);

if (flag("--profiles")) {
  const authors = store.popfeedNoteAuthors();
  for (let i = 0; i < authors.length; i += 25) {
    const batch = authors.slice(i, i + 25);
    const url = new URL("/xrpc/app.bsky.actor.getProfiles", APPVIEW);
    for (const d of batch) url.searchParams.append("actors", d);
    try {
      profileRequests++;
      const body = (await getJson(url)) as { profiles?: unknown[] };
      const got = (body.profiles ?? []).flatMap((p) => deriveProfile(p) ?? []);
      store.upsertNetworkProfiles(got, batch.filter((d) => !got.some((p) => p.did === d)), Date.now());
    } catch {
      // a later page view fetches them
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

const c = store.popfeedCounts();
console.log(
  JSON.stringify(
    {
      complete: totals.complete,
      repos: totals.repos,
      reposDone: totals.reposDone,
      reposFailed: totals.reposFailed,
      requests: totals.requests,
      profileRequests,
      listRecordsPages: totals.pages,
      recordsSeen: totals.records,
      recordsKept: totals.kept,
      index: c,
      seconds: Math.round((Date.now() - t0) / 1000),
      dbBytes: store.fileBytes(),
      ...(flag("--measure")
        ? {
            eventLoopMaxMs: +(loop.max / 1e6).toFixed(1),
            eventLoopP99Ms: +(loop.percentile(99) / 1e6).toFixed(1),
            slowestPageTxMs: +slowestTxMs.toFixed(1),
            slowestStateSaveMs: +slowestStateMs.toFixed(1),
          }
        : {}),
    },
    null,
    2,
  ),
);
store.close();
