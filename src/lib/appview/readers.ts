/**
 * THE seam between pages and the appview index. Each reader takes the
 * signed-in caller's agent (its DID keys every query — no reader ever takes a
 * DID from anywhere else) and routing, and answers from the index when
 * indexReadiness() says it is usable for that account; otherwise it calls the
 * page's original PDS function, unchanged. Both paths return the same shapes:
 * where a PDS path ran a transform over listRecords values, the index path
 * runs the SAME transform over the stored raw record values.
 *
 * What stays on the PDS, by design:
 *  - spaces-routed accounts (indexReadiness: "spaces-not-served");
 *  - the shared watchlist (other members' entries are not indexed);
 *  - writes: the index may locate a record, the PDS copy is what is modified
 *    (see findWorkItem in records.ts).
 */
import type { Agent } from "@atproto/api";
import type { RecordRouting } from "@/lib/atproto/routing";
import { WATCH_COLLECTION, toWatchRecord } from "@/lib/atproto/records";
import { getHistoryPage, historyEntries, HISTORY_PAGE_SIZE, type HistoryPage } from "@/lib/history";
import { getStore, indexReadiness, readyStore } from "./service";
import type { RawRecord, Store } from "./store";

type Caller = Agent & { did: string };

// Index-path history cursors carry this prefix; anything else is a PDS
// listRecords cursor. The path that served page 1 serves every later page of
// that walk, so a walk never mixes the two orders.
const INDEX_CURSOR = "ix:";

function watchUri(did: string, rkey: string): string {
  return `at://${did}/${WATCH_COLLECTION}/${rkey}`;
}

function asWatchRecords(did: string, records: RawRecord[]) {
  return records.map((r) => toWatchRecord({ uri: watchUri(did, r.rkey), value: r.value }));
}

// For continuing a walk the index started: the rows are still valid while a
// re-read runs or a stale mark waits for one (it can only be missing the
// newest changes), so only "has this account ever been fully indexed" counts.
function pagingStore(did: string): Store | null {
  const store = getStore();
  const account = store?.getAccount(did);
  return store && account?.backfillCompletedAt ? store : null;
}

// TVLOG_READER_LOG=1 logs which path answered each read (reader name and
// path only — never a DID or record contents). For measuring and checks.
const LOG_PATHS = process.env.TVLOG_READER_LOG === "1";
function served<T>(reader: string, path: "index" | "pds", value: T): T {
  if (LOG_PATHS) console.info(`[readers] ${reader} ${path}`);
  return value;
}

/**
 * A /history Episodes page. Index: true watched order, keyset-paginated on
 * (watchedAt, rkey) — a backdated or imported watch is on the page its time
 * puts it, so rows never reorder after "Load more". PDS: getHistoryPage
 * (rkey order, re-sorted per page and on the client).
 */
export async function historyPage(
  agent: Caller,
  routing: RecordRouting,
  cursor?: string,
): Promise<HistoryPage> {
  const did = agent.did;
  const fromIndex = cursor?.startsWith(INDEX_CURSOR);
  const store = fromIndex ? pagingStore(did) : cursor ? null : readyStore(did, routing);
  if (fromIndex && !store) {
    // The index went away mid-walk (disabled, or a new process without it):
    // there is no PDS position for an index cursor, so restart the walk on
    // the PDS — the client de-duplicates rows it already has.
    return served("history", "pds", await getHistoryPage(agent, did, routing.diary));
  }
  if (!store) {
    return served("history", "pds", await getHistoryPage(agent, did, routing.diary, cursor));
  }
  const page = store.watchRecordsPage(did, {
    limit: HISTORY_PAGE_SIZE,
    cursor: fromIndex ? cursor!.slice(INDEX_CURSOR.length) : null,
  });
  return served("history", "index", {
    entries: await historyEntries(asWatchRecords(did, page.records), "as-given"),
    ...(page.cursor ? { cursor: INDEX_CURSOR + page.cursor } : {}),
    ordered: true,
  });
}

/** For /api/appview/status: the caller's readiness, as the readers see it. */
export function readinessFor(did: string, routing: RecordRouting) {
  return indexReadiness(did, routing);
}
