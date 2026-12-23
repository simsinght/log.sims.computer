import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { withAuth, type AuthedAgent } from "@/lib/route";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { listRecords, type WriteDestination } from "@/lib/atproto/write";
import { rkeyFromUri } from "@/lib/atproto/writeObserver";
import { appviewRuntime, getStore } from "@/lib/appview/service";
import { planFor } from "@/lib/appview/backfill";
import { readinessFor } from "@/lib/appview/readers";
import { runAb } from "@/lib/appview/ab";
import { indexedWatchRkeys } from "@/lib/watchIndex";
import { createTokenBuckets } from "@/lib/tiers/bucket";
import { SLOW_DOWN_MESSAGE } from "@/lib/tiers/messages";
import { singleton } from "@/lib/singleton";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Check of the appview for the CALLER ONLY: backfill state, whether the
 * readers would answer from the index (`ready`, with the reason when not),
 * row counts, and agreement with (a) the in-memory watch index when it is
 * warm, (b) with ?live=1, a fresh read-only scan of the PDS, and (c) with
 * ?ab=1, every reader computed through both paths (?ab=<name,...> for some;
 * ?detail=1 adds the first differing keys — ids only). Counts, hashes and ids
 * only — never record contents. POST re-runs the caller's backfill
 * (read-only on the PDS). ?wait=1 waits for a running backfill first.
 *
 * The two requests that read the caller's whole PDS (POST's backfill, and
 * ?live=1's scan of up to 500 pages per collection) share one per-account
 * token bucket, HEAVY_PER_MINUTE a minute (a burst of as many); past it, the
 * members search's 429 (SLOW_DOWN_MESSAGE, Retry-After in seconds). Nothing
 * in the app calls this route; it is for checking an account by hand, which
 * never needs more. A GET without live=1 is not limited.
 */
// Not exported: a route module may export only what Next knows.
const HEAVY_PER_MINUTE = 3;

function heavyBuckets() {
  return singleton("__tvlogAppviewStatusHeavy", () =>
    createTokenBuckets({ capacity: HEAVY_PER_MINUTE, perMinute: HEAVY_PER_MINUTE }),
  );
}

export const GET = withAuth((agent, request) => handle(agent, request, false));

export const POST = withAuth((agent, request) => handle(agent, request, true));

function hash(lines: string[]): string {
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}

async function handle(agent: AuthedAgent, request: NextRequest, force: boolean) {
  const did = agent.did;
  const params = request.nextUrl.searchParams;
  if ((force || params.get("live") === "1") && !heavyBuckets().take(did)) {
    return NextResponse.json(
      { error: SLOW_DOWN_MESSAGE },
      { status: 429, headers: { "Retry-After": String(Math.ceil(heavyBuckets().retryAfterMs(did) / 1000)) } },
    );
  }
  try {
    const routing = await resolveRouting(agent, await getSession());
    const store = getStore();
    if (!store) return NextResponse.json({ enabled: false });
    const rt = appviewRuntime();

    let forced: boolean | undefined;
    if (force) forced = await rt.forceBackfill(did, agent);
    else if (params.get("wait") === "1") await rt.waitForBackfill(did);

    const account = store.getAccount(did);
    if (!account) return NextResponse.json({ enabled: true, account: null });

    // (a) The in-memory watch index (src/lib/watchIndex.ts), when warm.
    const wi = indexedWatchRkeys(did, routing.diary);
    const dbRkeys = store.tvEpisodeWatchRkeys(did);
    let watchIndex: Record<string, unknown> = { warm: false };
    if (wi) {
      const idx = wi.sort();
      const sorted = [...dbRkeys].sort();
      watchIndex = {
        warm: true,
        index: { count: idx.length, hash: hash(idx) },
        db: { count: sorted.length, hash: hash(sorted) },
        agree: idx.length === sorted.length && hash(idx) === hash(sorted),
      };
    }

    // (b) Live scan of the PDS (read-only), collection by collection.
    let live: Record<string, unknown> | undefined;
    if (params.get("live") === "1") {
      live = {};
      for (const item of planFor(account)) {
        const started = Date.now();
        const lines: string[] = [];
        let pages = 0;
        let cursor: string | undefined;
        const dest: WriteDestination = item.dest;
        for (let page = 0; page < 500; page++) {
          const res = await listRecords(agent, dest, {
            repo: did,
            collection: item.collection,
            limit: 100,
            cursor,
          });
          pages++;
          for (const r of res.records) lines.push(`${rkeyFromUri(r.uri)} ${r.cid}`);
          cursor = res.cursor;
          if (!cursor || res.records.length === 0) break;
        }
        lines.sort();
        const db = store.recordKeys(did, item.collection).map((r) => `${r.rkey} ${r.cid}`).sort();
        live[item.collection] = {
          source: item.source,
          pds: { count: lines.length, hash: hash(lines), pages, ms: Date.now() - started },
          db: { count: db.length, hash: hash(db) },
          agree: lines.length === db.length && hash(lines) === hash(db),
        };
      }
    }

    let ab: Record<string, unknown> | undefined;
    const abParam = params.get("ab");
    if (abParam) {
      ab = await runAb(
        agent,
        routing,
        store,
        abParam === "1" ? null : abParam.split(","),
        params.get("detail") === "1",
      );
    }

    const js = rt.jetstream;
    return NextResponse.json({
      enabled: true,
      ready: readinessFor(did, routing),
      ...(forced === undefined ? {} : { forced }),
      account: {
        routing: account.routing,
        backfillState: account.backfillState,
        backfillRunning: rt.backfillRunningFor(did),
        backfillStartedAt: account.backfillStartedAt,
        backfillCompletedAt: account.backfillCompletedAt,
        backfillPages: account.backfillPages,
        backfillMs: account.backfillMs,
        backfillError: account.backfillError,
        lastReconcileAt: account.lastReconcileAt,
      },
      records: store.recordCounts(did),
      derived: store.derivedCounts(did),
      dbBytes: store.fileBytes(),
      jetstream: js ? { state: js.state, host: js.host, events: js.events, reconnects: js.reconnects, dids: js.dids } : null,
      watchIndex,
      ...(live ? { live } : {}),
      ...(ab ? { ab } : {}),
    });
  } catch (err) {
    console.error("[appview] status failed", {
      name: err instanceof Error ? err.name : typeof err,
    });
    return NextResponse.json({ error: "appview status failed" }, { status: 500 });
  }
}
