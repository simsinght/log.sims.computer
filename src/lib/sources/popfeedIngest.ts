/**
 * The one ingest path for Popfeed TV notes and dated logs, from every
 * account on the network: the network socket (src/lib/friends/server.ts,
 * live commits) and the operator's backfill (./popfeedBackfill.ts) both
 * hand records here. ./popfeedNotes.ts decides what is kept; everything
 * else is dropped before anything is stored, and a record that stops
 * passing (an update that empties its text) or is deleted loses its row.
 *
 * Off with TVLOG_POPFEED=off (nothing ingested, nothing shown). Accounts on
 * the operator's denylist (TVLOG_HIDDEN_DIDS) are dropped here, purged from
 * the index at start, and filtered again on read (src/lib/notesHere.ts, notePage.ts, ownNotes.ts).
 * Counts only in metrics; nothing here logs a DID, a key or text.
 *
 * Relative imports only (with .ts): the backfill script loads it under
 * plain Node.
 */
import { count } from "../metrics/counters.ts";
import { hiddenDidsEnv, popfeedReadOff } from "../config.ts";
import type { PopfeedApply } from "../appview/popfeedStore.ts";
import type { PopfeedLogRow, PopfeedNoteRow } from "./popfeedNotes.ts";
import {
  POPFEED_LOG,
  derivePopfeedLog,
  derivePopfeedNote,
  isPopfeedIngestCollection,
  parseHiddenDids,
} from "./popfeedNotes.ts";

/** What the ingest needs of the store (the appview Store has these). */
export interface PopfeedIngestStore {
  popfeedPutNote(did: string, collection: string, rkey: string, cid: string, row: PopfeedNoteRow, nowMs: number): PopfeedApply;
  popfeedPutLog(did: string, rkey: string, cid: string, row: PopfeedLogRow, nowMs: number): PopfeedApply;
  popfeedDelete(did: string, collection: string, rkey: string): boolean;
  popfeedPurge(dids: readonly string[]): number;
}

let hiddenCache: { raw: string; set: Set<string> } | null = null;

/** The operator's denylist, parsed once per value. */
export function hiddenDids(): Set<string> {
  const raw = hiddenDidsEnv();
  if (!hiddenCache || hiddenCache.raw !== raw) hiddenCache = { raw, set: parseHiddenDids(raw) };
  return hiddenCache.set;
}

export function popfeedIngestOn(): boolean {
  return !popfeedReadOff();
}

const DID_RE = /^did:(plc:[a-z2-7]{24}|web:[A-Za-z0-9.%:-]{1,253})$/;
const RKEY_RE = /^[A-Za-z0-9._:~-]{1,512}$/;

/**
 * One record (a create or update with its value, or `value` null for a
 * delete) through the filter into the index. Never throws.
 */
export function applyPopfeedRecord(
  store: PopfeedIngestStore,
  did: string,
  collection: string,
  rkey: string,
  cid: string,
  value: unknown,
  nowMs: number = Date.now(),
): PopfeedApply {
  if (!popfeedIngestOn() || !isPopfeedIngestCollection(collection)) return "none";
  if (!DID_RE.test(did) || !RKEY_RE.test(rkey) || rkey === "." || rkey === "..") {
    count("popfeed.dropped");
    return "none";
  }
  if (hiddenDids().has(did)) {
    count("popfeed.hidden");
    return "none";
  }
  try {
    if (value === null) {
      const gone = store.popfeedDelete(did, collection, rkey);
      if (gone) count("popfeed.removed");
      return gone ? "deleted" : "none";
    }
    if (collection === POPFEED_LOG) {
      const row = derivePopfeedLog(value, nowMs);
      if (!row) return dropped(store, did, collection, rkey);
      const r = store.popfeedPutLog(did, rkey, cid, row, nowMs);
      if (r === "inserted" || r === "updated") count("popfeed.stored");
      return r;
    }
    const row = derivePopfeedNote(did, collection, value);
    if (!row) return dropped(store, did, collection, rkey);
    const r = store.popfeedPutNote(did, collection, rkey, cid, row, nowMs);
    if (r === "inserted" || r === "updated") count("popfeed.stored");
    return r;
  } catch {
    count("popfeed.failures");
    return "none";
  }
}

// Not kept: and if an earlier version was, it goes now.
function dropped(store: PopfeedIngestStore, did: string, collection: string, rkey: string): PopfeedApply {
  count("popfeed.dropped");
  if (store.popfeedDelete(did, collection, rkey)) {
    count("popfeed.removed");
    return "deleted";
  }
  return "none";
}

/** A Jetstream commit on one of the Popfeed collections (the network socket). Never throws. */
export function applyPopfeedCommit(
  store: PopfeedIngestStore,
  c: { did: string; collection: string; rkey: string; operation: string; cid: string | null; record: Record<string, unknown> | null },
  nowMs: number = Date.now(),
): PopfeedApply {
  count("popfeed.events");
  if (c.operation === "delete") return applyPopfeedRecord(store, c.did, c.collection, c.rkey, "", null, nowMs);
  if (!c.record) return "none";
  return applyPopfeedRecord(store, c.did, c.collection, c.rkey, c.cid ?? "", c.record, nowMs);
}

/** At start: whatever the index holds of hidden accounts goes. Rows removed. */
export function purgeHidden(store: PopfeedIngestStore): number {
  try {
    return store.popfeedPurge([...hiddenDids()]);
  } catch {
    count("popfeed.failures");
    return 0;
  }
}
