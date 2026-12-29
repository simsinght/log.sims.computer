/**
 * Full re-read of one account's indexed collections into the appview, staged
 * and then swapped in at the end (so records deleted on the PDS disappear
 * here too).
 *
 * Where each collection is read from follows the account's routing, exactly as
 * the app reads it: the diary (at.stim.tv.log) from the public repo or
 * the user's diary space; lists/listItems (at.stim.tv.list*), favorites and follows always from
 * the public repo, and so is the settings record (at.stim.tv.settings);
 * the user's OWN shared-watchlist entries from the watchlist space when it
 * exists. Public-repo reads are unauthenticated (listRecords is public), so a
 * reconcile can run with no session; space reads need the user's agent and are
 * skipped (rows kept as they are) without one.
 *
 * Sequential pages of 100, like the app's existing scans, one staging
 * transaction per page; the swap is in chunks too (recordsStore.ts
 * commitStageChunked: what a reader can see while it runs, and why that is
 * safe).
 */
import { AtpAgent, type Agent } from "@atproto/api";
import {
  PUBLIC_REPO,
  listRecords,
  type WriteDestination,
} from "@/lib/atproto/write";
import { rkeyFromUri } from "@/lib/atproto/writeObserver";
import { guardedFetch } from "@/lib/net/safeFetch";
import { FAVORITE, FAVORITE_EPISODE, FAVORITE_SEASON, FOLLOW, LIST, LIST_ITEM, RATING, SETTINGS, WATCH, WATCHLIST_ITEM } from "./derive";
import type { AccountRow, Source, StagedRecord, Store } from "./store";

// Matches the importer's / watch index's ceiling: 50,000 records.
const MAX_PAGES = 500;

export interface PlanItem {
  collection: string;
  dest: WriteDestination;
  source: Source;
}

export function planFor(account: AccountRow): PlanItem[] {
  const plan: PlanItem[] = [
    { collection: LIST_ITEM, dest: PUBLIC_REPO, source: "repo" },
    { collection: LIST, dest: PUBLIC_REPO, source: "repo" },
    // Favorites are public-repo records for every account, space diary or not.
    { collection: FAVORITE, dest: PUBLIC_REPO, source: "repo" },
    { collection: FAVORITE_SEASON, dest: PUBLIC_REPO, source: "repo" },
    { collection: FAVORITE_EPISODE, dest: PUBLIC_REPO, source: "repo" },
    // So are follows on tvlog (src/lib/follows.ts).
    { collection: FOLLOW, dest: PUBLIC_REPO, source: "repo" },
    // And ratings (src/lib/ratings.ts).
    { collection: RATING, dest: PUBLIC_REPO, source: "repo" },
    // And the settings record (one record; its displayName is the account's
    // tvlog name in the members directory).
    { collection: SETTINGS, dest: PUBLIC_REPO, source: "repo" },
  ];
  if (account.routing === "space" && account.diarySpace) {
    plan.unshift({
      collection: WATCH,
      dest: { kind: "space", spaceUri: account.diarySpace },
      source: "space",
    });
  } else {
    plan.unshift({ collection: WATCH, dest: PUBLIC_REPO, source: "repo" });
  }
  if (account.watchlistSpace) {
    plan.push({
      collection: WATCHLIST_ITEM,
      dest: { kind: "space", spaceUri: account.watchlistSpace },
      source: "space",
    });
  }
  return plan;
}

export interface BackfillResult {
  pages: number;
  records: number;
  ms: number;
  skippedCollections: string[];
  inserted: number;
  updated: number;
  unchanged: number;
  deleted: number;
}

export async function runBackfill(opts: {
  store: Store;
  account: AccountRow;
  // The signed-in user's agent, when there is one: needed for space reads.
  userAgent: Agent | null;
  // Keys ("<collection>/<rkey>") written live while this ran; read at commit.
  touched: Set<string>;
}): Promise<BackfillResult> {
  const { store, account, userAgent, touched } = opts;
  if (!account.pds) throw new Error("account has no PDS URL");
  const started = Date.now();
  const publicAgent = new AtpAgent({ service: account.pds, fetch: guardedFetch });

  store.clearStage(account.did);
  store.markBackfillStarted(account.did, started);

  let pages = 0;
  let records = 0;
  const done: string[] = [];
  const skipped: string[] = [];
  try {
    for (const item of planFor(account)) {
      const agent = item.dest.kind === "space" ? userAgent : publicAgent;
      if (!agent) {
        skipped.push(item.collection);
        continue;
      }
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const res = await listRecords(agent, item.dest, {
          repo: account.did,
          collection: item.collection,
          limit: 100,
          cursor,
        });
        pages++;
        const rows: StagedRecord[] = res.records.map((r) => ({
          collection: item.collection,
          rkey: rkeyFromUri(r.uri),
          cid: r.cid,
          source: item.source,
          value: r.value,
        }));
        store.stagePage(account.did, rows);
        records += rows.length;
        cursor = res.cursor;
        if (!cursor || res.records.length === 0) break;
        if (page === MAX_PAGES - 1) {
          // Don't sweep a collection we couldn't read to the end.
          throw new Error(`more than ${MAX_PAGES} pages of ${item.collection}`);
        }
      }
      done.push(item.collection);
    }
    const ms = Date.now() - started;
    // In short transactions with a yield between them: a whole account in
    // one held the event loop for seconds on a slow server.
    const counts = await store.commitStageChunked(account.did, done, touched, {
      pages,
      ms,
      at: Date.now(),
    });
    return { pages, records, ms, skippedCollections: skipped, ...counts };
  } catch (err) {
    store.clearStage(account.did);
    throw err;
  }
}
