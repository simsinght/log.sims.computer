/**
 * The signed-in account's private notes (at.stim.tv.note in its diary space),
 * by rkey, for overlaying onto its own logs (overlayNotes in
 * ./atproto/privateNotes). Only ever asked for the caller's own DID, with a
 * space URI routing handed out because this session's token can reach it.
 *
 * Where they are kept between reads:
 *  - with the appview on: its `private_notes` table (schema v4), apart from
 *    watches.note, read by nothing but this module;
 *  - without it: this process's memory.
 * How they get there: a full listRecords of the space the first time a page
 * needs them (awaited), again in the background when the copy is over
 * STALE_MS old, and write-through from the app's own note writes. The space
 * is not on the firehose, so a note written by another client shows after
 * the next re-read.
 *
 * Never throws: when the space can't be read (no grant on this token, PDS
 * down) the notes are just absent, or the last good copy is used.
 */
import type { Agent } from "@atproto/api";
import { listPrivateNotes } from "@/lib/atproto/privateNotes";
import { getStore } from "@/lib/appview/service";
import type { Store } from "@/lib/appview/store";

const STALE_MS = 15 * 60 * 1000;

interface MemEntry {
  space: string;
  notes: Map<string, string>;
  syncedAt: number | null;
}

interface Globals {
  mem: Map<string, MemEntry>;
  running: Map<string, Promise<void>>;
  // rkeys written by the app while a full read of that account ran.
  touched: Map<string, Set<string>>;
}

const g = globalThis as unknown as { __tvlogPrivateNotes?: Globals };
const S: Globals = (g.__tvlogPrivateNotes ??= {
  mem: new Map(),
  running: new Map(),
  touched: new Map(),
});

function store(): Store | null {
  try {
    return getStore();
  } catch {
    return null;
  }
}

function memFor(did: string, space: string): MemEntry {
  let e = S.mem.get(did);
  if (!e || e.space !== space) {
    e = { space, notes: new Map(), syncedAt: null };
    S.mem.set(did, e);
  }
  return e;
}

function syncedAt(did: string, space: string): number | null {
  const st = store();
  if (st) {
    try {
      return st.privateNoteSyncedAt(did, space);
    } catch (err) {
      logError("sync state read failed", err);
    }
  }
  return memFor(did, space).syncedAt;
}

function current(did: string, space: string): ReadonlyMap<string, string> {
  const st = store();
  if (st) {
    try {
      if (st.privateNoteSyncedAt(did, space) !== null) return st.privateNotes(did);
    } catch (err) {
      logError("read failed", err);
    }
  }
  return memFor(did, space).notes;
}

// Runs `fn` outside the request that triggered it (see appview/service.ts
// detached: Next's fetch de-duplication must not answer a background re-read).
function detached<T>(fn: () => T): T {
  const root = (globalThis as { __tvlogRootContext?: <R>(f: () => R) => R })
    .__tvlogRootContext;
  return root ? root(fn) : fn();
}

function sync(agent: Agent, did: string, space: string): Promise<void> {
  const inflight = S.running.get(did);
  if (inflight) return inflight;
  const touched = new Set<string>();
  S.touched.set(did, touched);
  const p = detached(async () => {
    const notes = await listPrivateNotes(agent, did, space);
    const at = Date.now();
    const mem = memFor(did, space);
    for (const [rkey, text] of notes) if (!touched.has(rkey)) mem.notes.set(rkey, text);
    for (const rkey of [...mem.notes.keys()]) {
      if (!notes.has(rkey) && !touched.has(rkey)) mem.notes.delete(rkey);
    }
    mem.syncedAt = at;
    const st = store();
    if (st) {
      try {
        st.replacePrivateNotes(did, space, notes, touched, at);
      } catch (err) {
        logError("store write failed; kept in memory", err);
      }
    }
  });
  const tracked = p
    .catch((err) => logError("space read failed; notes absent or as last read", err))
    .finally(() => {
      S.running.delete(did);
      S.touched.delete(did);
    });
  S.running.set(did, tracked);
  return tracked;
}

/**
 * The account's private notes by rkey. Reads the space when nothing has
 * been read yet (awaited) or the copy is stale (in the background).
 */
export async function privateNotesFor(
  agent: Agent,
  did: string,
  space: string,
): Promise<ReadonlyMap<string, string>> {
  try {
    const at = syncedAt(did, space);
    if (at === null) await sync(agent, did, space);
    else if (Date.now() - at > STALE_MS) void sync(agent, did, space);
    return current(did, space);
  } catch (err) {
    logError("overlay read failed; notes absent", err);
    return new Map();
  }
}

/** Write-through for one note the app just wrote (null = deleted). */
export function recordPrivateNoteWrite(
  did: string,
  space: string,
  rkey: string,
  text: string | null,
): void {
  try {
    S.touched.get(did)?.add(rkey);
    const mem = memFor(did, space);
    if (text === null) mem.notes.delete(rkey);
    else mem.notes.set(rkey, text);
    const st = store();
    if (st) st.setPrivateNote(did, rkey, text, Date.now());
  } catch (err) {
    logError("write-through failed", err);
  }
}

function logError(msg: string, err: unknown): void {
  // Error names/codes only, no DIDs or note text.
  const e = err as { name?: string; status?: number; error?: string; code?: string };
  console.error(`[privateNotes] ${msg}`, {
    error: [e?.name, e?.status, e?.error, e?.code].filter(Boolean).join(":") || "unknown",
  });
}
