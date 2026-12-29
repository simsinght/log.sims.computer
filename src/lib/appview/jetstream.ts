/**
 * A small Jetstream v2 client (Bluesky's JSON firehose), verified against the
 * live public servers on 2026-12-01:
 *
 *   wss://jetstream.us-{east,west}.bsky.network/xrpc/network.bsky.jetstream.subscribeEvents
 *     ?collections=<nsid>&...   (repeat; ≤100)  — constrains commit events only
 *     &dids=<did>&...           (repeat; ≤10,000)
 *     &kinds=commit&kinds=sync
 *     &cursor=<n>               inclusive; a seq, OR a unix-µs timestamp for
 *                               the live tail (seq numbers differ per host, so
 *                               we resume by time: host-independent)
 *
 * Each message: {"$type":"message","payload":{"$type":
 * "network.bsky.jetstream.subscribeEvents#commit", did, seq, time (ISO, µs),
 * operation: create|update|delete, collection, rkey, rev, cid?, record?}}.
 * Delivery is at-least-once; handlers are idempotent (did+collection+rkey,
 * cid compare). There is no in-band "update my filter" message in v2, so a new
 * DID set means a reconnect (with the cursor, so nothing is lost).
 *
 * The only things sent are the protocol's filter (DIDs + collections) and a
 * cursor. Uses Node's global WebSocket (undici); no dependency.
 */
import { addMsSince, count, type CounterName, msStart, peak, type MsStart, type PeakName } from "../metrics/counters.ts";

export interface JetCommit {
  did: string;
  seq: number;
  timeUs: number;
  operation: "create" | "update" | "delete";
  collection: string;
  rkey: string;
  cid: string | null;
  record: Record<string, unknown> | null;
}

export type JetEvent =
  | { kind: "commit"; commit: JetCommit }
  // A repo-level resync notice (#sync) or anything else carrying a DID that
  // means "re-read this account".
  | { kind: "resync"; did: string; timeUs: number }
  | { kind: "other"; timeUs: number | null };

export const JETSTREAM_HOSTS = [
  "wss://jetstream.us-east.bsky.network",
  "wss://jetstream.us-west.bsky.network",
];
const PATH = "/xrpc/network.bsky.jetstream.subscribeEvents";

/** "2026-12-01T09:15:00.233344Z" -> unix microseconds (null if unparseable). */
export function isoToMicros(iso: unknown): number | null {
  if (typeof iso !== "string") return null;
  const m = /^(.*T\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d)$/.exec(iso);
  if (!m) return null;
  const secMs = Date.parse(`${m[1]}${m[3]}`);
  if (Number.isNaN(secMs)) return null;
  const frac = (m[2] ?? "").padEnd(6, "0").slice(0, 6);
  return secMs * 1000 + Number(frac);
}

/** Parses one Jetstream v2 text frame. Throws on malformed JSON. */
export function parseMessage(text: string): JetEvent {
  const msg = JSON.parse(text) as { payload?: Record<string, unknown> };
  const p = msg?.payload;
  if (!p || typeof p !== "object") return { kind: "other", timeUs: null };
  const type = typeof p.$type === "string" ? p.$type : "";
  const timeUs = isoToMicros(p.time);
  if (type.endsWith("#commit")) {
    const op = p.operation;
    if (
      typeof p.did === "string" &&
      typeof p.collection === "string" &&
      typeof p.rkey === "string" &&
      (op === "create" || op === "update" || op === "delete") &&
      timeUs !== null
    ) {
      return {
        kind: "commit",
        commit: {
          did: p.did,
          seq: typeof p.seq === "number" ? p.seq : 0,
          timeUs,
          operation: op,
          collection: p.collection,
          rkey: p.rkey,
          cid: typeof p.cid === "string" ? p.cid : null,
          record:
            p.record && typeof p.record === "object"
              ? (p.record as Record<string, unknown>)
              : null,
        },
      };
    }
    return { kind: "other", timeUs };
  }
  if (type.endsWith("#sync") && typeof p.did === "string" && timeUs !== null) {
    return { kind: "resync", did: p.did, timeUs };
  }
  return { kind: "other", timeUs };
}

export function buildUrl(
  host: string,
  opts: {
    dids: string[];
    collections: readonly string[];
    cursorUs: number | null;
    kinds?: readonly string[];
  },
): string {
  const u = new URL(PATH, host);
  for (const c of opts.collections) u.searchParams.append("collections", c);
  for (const d of opts.dids) u.searchParams.append("dids", d);
  for (const k of opts.kinds ?? DEFAULT_KINDS) u.searchParams.append("kinds", k);
  if (opts.cursorUs !== null) u.searchParams.set("cursor", String(opts.cursorUs));
  return u.toString();
}

const DEFAULT_KINDS = ["commit", "sync"] as const;

/** The counters one socket bumps (each socket has its own set). */
export interface JetstreamCounters {
  messages: CounterName;
  bytes: CounterName;
  handleMs: CounterName;
  unparseable: CounterName;
  handlerErrors: CounterName;
  connects: CounterName;
  reconnects: CounterName;
}

const TRACKED_COUNTERS: JetstreamCounters = {
  messages: "jetstream.messages",
  bytes: "jetstream.bytes",
  handleMs: "jetstream.handleMs",
  unparseable: "jetstream.unparseable",
  handlerErrors: "jetstream.handlerErrors",
  connects: "jetstream.connects",
  reconnects: "jetstream.reconnects",
};

export interface JetstreamOptions {
  hosts?: string[];
  collections: readonly string[];
  // Current DID filter; re-read on every (re)connect. null: no DID filter at
  // all (every account's commits in `collections`: the Friends row's network
  // feed, src/lib/friends). With a DID filter and no DIDs the socket idles.
  dids: (() => string[]) | null;
  // Event kinds to ask for (default commit + sync). A socket without a DID
  // filter must ask for commits only: `collections` constrains commit events,
  // so #sync would be every account on the network.
  kinds?: readonly string[];
  counters?: JetstreamCounters;
  // Resume point (unix µs of the last applied event), or null.
  loadCursor: () => number | null;
  // Called once a message has been fully handled; persist it.
  saveCursor: (timeUs: number) => void;
  onEvent: (e: JetEvent) => void;
  // A resume point too old to replay (or none): the caller should re-read
  // every account to cover the gap, then (on success) save `openedUs` as the
  // cursor — everything after it arrives on this socket. Called on open.
  onGap: (openedUs: number) => void;
  log?: (msg: string, fields?: Record<string, unknown>) => void;
}

// Replay a little before the last applied event on every reconnect.
const REWIND_US = 5_000_000;
// Jetstream's replay window is bounded (~1.5 days observed); past this we
// don't trust a replay to be complete and fall back to a reconcile.
const MAX_REPLAY_US = 20 * 3600 * 1_000_000;
// With a DID filter, silence is normal; reconnect anyway after this long so a
// half-open connection can't stall ingest forever (the cursor makes it free).
const IDLE_RECONNECT_MS = 30 * 60 * 1000;
// A handshake that hasn't opened by now is abandoned (and the next host tried).
const CONNECT_TIMEOUT_MS = 15 * 1000;
const BACKOFF_MIN_MS = 1000;
const BACKOFF_MAX_MS = 5 * 60 * 1000;

export interface JetstreamStatus {
  state: "idle" | "connecting" | "open" | "backoff" | "stopped";
  host: string | null;
  connectedSince: number | null;
  lastEventAt: number | null;
  // When the socket last stopped being open (or the stream started); null
  // while open. Readers use it to stop trusting the index after a long outage.
  downSince: number | null;
  events: number;
  reconnects: number;
  dids: number;
}

/**
 * The stream's part of /api/healthz: counts and durations only. Telling a
 * quiet period from a stall: `cursorAgeSeconds` is the time since the last
 * event from a tracked account in a tracked collection (it grows while those
 * accounts are quiet); `lastMessageAgeSeconds` the time since the last event
 * this process handled (null: none since start); `openForSeconds` how long
 * the current socket has been open (null: not open).
 */
export function jetstreamHealth(
  status: Pick<JetstreamStatus, "state" | "connectedSince" | "lastEventAt"> | null | undefined,
  cursorUs: number,
  now: number = Date.now(),
): {
  state: string;
  connected: boolean;
  cursorAgeSeconds: number | null;
  lastMessageAgeSeconds: number | null;
  openForSeconds: number | null;
} {
  const open = status?.state === "open";
  const secs = (ms: number) => Math.max(0, Math.round(ms / 1000));
  return {
    state: status?.state ?? "not-started",
    connected: open,
    cursorAgeSeconds: cursorUs ? Math.round((now * 1000 - cursorUs) / 1e6) : null,
    lastMessageAgeSeconds: status?.lastEventAt ? secs(now - status.lastEventAt) : null,
    openForSeconds: open && status?.connectedSince ? secs(now - status.connectedSince) : null,
  };
}

export function createJetstream(opts: JetstreamOptions) {
  const hosts = opts.hosts?.length ? opts.hosts : JETSTREAM_HOSTS;
  const log = opts.log ?? (() => {});
  const C = opts.counters ?? TRACKED_COUNTERS;
  // One message's synchronous handling: its ms, and the longest per sample.
  const handleMax: PeakName = C.handleMs.startsWith("network.") ? "network.handleMaxMs" : "jetstream.handleMaxMs";
  const handled = (started: MsStart) => {
    const ms = performance.now() - started;
    addMsSince(C.handleMs, started);
    peak(handleMax, ms);
  };
  const didFilter = opts.dids;
  let ws: WebSocket | null = null;
  let hostIdx = 0;
  let backoff = BACKOFF_MIN_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let subscribedDids = "";
  const status: JetstreamStatus = {
    state: "idle",
    host: null,
    connectedSince: null,
    lastEventAt: null,
    downSince: Date.now(),
    events: 0,
    reconnects: 0,
    dids: 0,
  };

  function clearTimers(): void {
    if (timer) clearTimeout(timer);
    if (idleTimer) clearTimeout(idleTimer);
    timer = idleTimer = null;
  }

  function armIdle(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      log("idle; reconnecting");
      reconnect(0);
    }, IDLE_RECONNECT_MS);
    idleTimer.unref?.();
  }

  function connect(): void {
    clearTimers();
    if (stopped) return;
    const dids = didFilter ? [...new Set(didFilter())].sort() : [];
    subscribedDids = dids.join(",");
    status.dids = dids.length;
    if (didFilter && dids.length === 0) {
      // Nothing to follow; a refresh() starts us when an account appears.
      status.state = "idle";
      status.host = null;
      return;
    }
    const saved = opts.loadCursor();
    const nowUs = Date.now() * 1000;
    let cursorUs: number | null = null;
    let gap = true;
    if (saved !== null && nowUs - saved < MAX_REPLAY_US) {
      cursorUs = Math.max(0, saved - REWIND_US);
      gap = false;
    }
    const host = hosts[hostIdx % hosts.length];
    status.state = "connecting";
    status.host = host;
    let sock: WebSocket;
    try {
      sock = new WebSocket(buildUrl(host, { dids, collections: opts.collections, cursorUs, kinds: opts.kinds }));
    } catch (err) {
      log("connect threw", { name: err instanceof Error ? err.name : "unknown" });
      scheduleRetry();
      return;
    }
    ws = sock;
    idleTimer = setTimeout(() => {
      if (ws !== sock || status.state === "open") return;
      log("connect timed out", { host });
      ws = null;
      try {
        sock.close();
      } catch {
        // ignore
      }
      scheduleRetry();
    }, CONNECT_TIMEOUT_MS);
    idleTimer.unref?.();
    sock.onopen = () => {
      if (ws !== sock) return;
      status.state = "open";
      status.connectedSince = Date.now();
      status.downSince = null;
      backoff = BACKOFF_MIN_MS;
      count(C.connects);
      log("connected", { host, dids: dids.length, resumed: !gap });
      armIdle();
      if (gap) opts.onGap(Date.now() * 1000 - REWIND_US);
    };
    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      armIdle();
      if (typeof ev.data !== "string") return;
      const started = msStart();
      count(C.messages);
      count(C.bytes, Buffer.byteLength(ev.data));
      let e: JetEvent;
      try {
        e = parseMessage(ev.data);
      } catch {
        count(C.unparseable);
        handled(started);
        log("unparseable message dropped");
        return;
      }
      try {
        opts.onEvent(e);
      } catch (err) {
        // Never let one bad event stop the stream; reconcile repairs it.
        count(C.handlerErrors);
        log("event handler failed", { name: err instanceof Error ? err.name : "unknown" });
      }
      status.events++;
      status.lastEventAt = Date.now();
      const t = e.kind === "commit" ? e.commit.timeUs : e.timeUs;
      if (t !== null) {
        try {
          opts.saveCursor(t);
        } catch (err) {
          log("cursor save failed", { name: err instanceof Error ? err.name : "unknown" });
        }
      }
      handled(started);
    };
    sock.onerror = () => {
      // onclose follows; handled there.
    };
    sock.onclose = (ev) => {
      if (ws !== sock) return;
      ws = null;
      status.connectedSince = null;
      status.downSince ??= Date.now();
      if (stopped) return;
      log("closed", { code: ev.code });
      scheduleRetry();
    };
  }

  function scheduleRetry(): void {
    clearTimers();
    if (stopped) return;
    status.state = "backoff";
    status.reconnects++;
    count(C.reconnects);
    hostIdx++; // alternate hosts
    const wait = Math.min(backoff, BACKOFF_MAX_MS);
    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
    timer = setTimeout(connect, wait + Math.floor(Math.random() * 250));
    timer.unref?.();
  }

  function reconnect(delayMs: number): void {
    const old = ws;
    ws = null;
    status.connectedSince = null;
    status.downSince ??= Date.now();
    clearTimers();
    if (old) {
      try {
        old.close();
      } catch {
        // already closed
      }
    }
    status.state = "backoff";
    timer = setTimeout(connect, delayMs);
    timer.unref?.();
  }

  return {
    start(): void {
      stopped = false;
      connect();
    },
    /** Re-subscribe if the DID set changed (v2 has no in-band filter update). */
    refresh(): void {
      if (stopped || !didFilter) return;
      const next = [...new Set(didFilter())].sort().join(",");
      if (next === subscribedDids && status.state !== "idle") return;
      reconnect(0);
    },
    stop(): void {
      stopped = true;
      status.state = "stopped";
      const old = ws;
      ws = null;
      clearTimers();
      try {
        old?.close();
      } catch {
        // ignore
      }
    },
    status(): JetstreamStatus {
      return { ...status };
    },
  };
}

export type Jetstream = ReturnType<typeof createJetstream>;
