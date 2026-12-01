import { createHash } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getAuthedAgent } from "@/lib/atproto/agent";
import { getSession } from "@/lib/session";
import { resolveRouting } from "@/lib/atproto/routing";
import { listRecords, type WriteDestination } from "@/lib/atproto/write";
import { rkeyFromUri } from "@/lib/atproto/writeObserver";
import { appviewRuntime, getStore } from "@/lib/appview/service";
import { planFor } from "@/lib/appview/backfill";
import { readinessFor } from "@/lib/appview/readers";
import { runAb } from "@/lib/appview/ab";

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
 */
export async function GET(request: NextRequest) {
  return handle(request, false);
}

export async function POST(request: NextRequest) {
  return handle(request, true);
}

function hash(lines: string[]): string {
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}

async function handle(request: NextRequest, force: boolean) {
  const agent = await getAuthedAgent();
  if (!agent?.did) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const did = agent.did;
  const params = request.nextUrl.searchParams;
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

    // (a) The in-memory watch index (src/lib/watchIndex.ts), read from its
    // globalThis map without touching that module: same key, same filter.
    const key =
      routing.diary.kind === "space" ? `${did}|space|${routing.diary.spaceUri}` : `${did}|public`;
    const wi = (
      globalThis as unknown as {
        __tvlogWatchIndex?: Map<string, { watches: { rkey: string }[] | null }>;
      }
    ).__tvlogWatchIndex?.get(key)?.watches;
    const dbRkeys = store.tvEpisodeWatchRkeys(did);
    let watchIndex: Record<string, unknown> = { warm: false };
    if (wi) {
      const idx = wi.map((w) => w.rkey).sort();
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
        agent as typeof agent & { did: string },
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
