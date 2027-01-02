/**
 * Standalone checks for the home's Friends row (src/lib/friends): record
 * validation, the network index's create/update/delete handling (only
 * followed accounts stored), retention, import/backfill exclusion, the
 * collapse rule and the 10-item cap, follows and profile caches, catch-ups
 * and discovery, the collection-only Jetstream socket and its gap policy (a
 * fake WebSocket), the feature flag, privacy of metrics/health, and the
 * friends query's plan and timing at 5,000 follows x 100k rows. No network,
 * no accounts. Run with `node scripts/friends-check.ts` (Node >= 22.18).
 * Exits non-zero on any failed check.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BACKFILL_GAP_MS,
  FRIENDS_MAX,
  PER_ACCOUNT_CAP,
  RETENTION_MS,
  collapseFriendsItems,
  deriveNetworkLog,
  deriveProfile,
  friendName,
  friendsWhat,
  activityAnchor,
  type FriendLog,
} from "../src/lib/friends/feed.ts";
import { friendsEnabled } from "../src/lib/config.ts";
import { LIMITS, createFriends, type FriendsDeps } from "../src/lib/friends/core.ts";
import { openStore, type Store } from "../src/lib/appview/store.ts";
import { createJetstream, type JetEvent } from "../src/lib/appview/jetstream.ts";
import { counterTotals, resetCounters } from "../src/lib/metrics/counters.ts";
import { findIdentifiers, makeSample } from "../src/lib/metrics/core.ts";
import { guardedGetJson, isPrivateAddress, vetUrl } from "../src/lib/net/safeFetch.ts";
import https from "node:https";
import { execFileSync } from "node:child_process";

let failures = 0;
function check(name: string, cond: boolean, detail?: unknown): void {
  if (cond) console.log(`  ok   ${name}`);
  else {
    failures++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : ` :: ${JSON.stringify(detail)}`}`);
  }
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse("2026-12-07T20:00:00Z");

// did:plc:<24 base32 chars>, distinct per n.
function did(n: number): string {
  let s = "";
  let x = n;
  do {
    s = String.fromCharCode(97 + (x % 20)) + s;
    x = Math.floor(x / 20);
  } while (x > 0);
  return `did:plc:${s.padStart(24, "z")}`;
}
const iso = (ms: number) => new Date(ms).toISOString();
// Record keys that sort like TIDs (newer = larger).
const rk = (n: number) => `3m${String(n).padStart(10, "0")}`;
function rec(o: { tmdbId?: unknown; season?: unknown; episode?: unknown; watched?: number; created?: number; mediaType?: unknown; precision?: unknown; note?: string } = {}) {
  const created = o.created ?? T0 - HOUR;
  return {
    $type: "at.stim.tv.log",
    tmdbId: o.tmdbId ?? "1396",
    mediaType: o.mediaType ?? "tv",
    season: o.season ?? 1,
    episode: o.episode ?? 1,
    watchedAt: iso(o.watched ?? created - 10 * MIN),
    createdAt: iso(created),
    ...(o.precision !== undefined ? { watchedAtPrecision: o.precision } : {}),
    ...(o.note ? { note: o.note, tags: ["secret-tag"] } : {}),
  };
}
function commit(d: string, rkey: string, op: "create" | "update" | "delete", record: unknown, atMs = T0): JetEvent {
  return {
    kind: "commit",
    commit: { did: d, seq: 0, timeUs: atMs * 1000, operation: op, collection: "at.stim.tv.log", rkey, cid: "bafyx", record: (record ?? null) as Record<string, unknown> | null },
  };
}

// --- a harness around createFriends --------------------------------------------------

interface Harness {
  store: Store;
  f: ReturnType<typeof createFriends>;
  clock: { t: number };
  pds: Map<string, { rkey: string; value: unknown }[]>;
  follows: Map<string, string[]>;
  calls: { follows: number; profiles: string[][]; catchups: string[]; discovery: number };
  failFollows: { on: boolean };
  failProfiles: { on: boolean };
  logs: unknown[];
  relay: string[] | null;
}
function harness(extra: Partial<FriendsDeps> = {}): Harness {
  const store = openStore(":memory:");
  const clock = { t: T0 };
  const pds = new Map<string, { rkey: string; value: unknown }[]>();
  const follows = new Map<string, string[]>();
  const calls = { follows: 0, profiles: [] as string[][], catchups: [] as string[], discovery: 0 };
  const failFollows = { on: false };
  const failProfiles = { on: false };
  const logs: unknown[] = [];
  const h: Harness = { store, f: null as never, clock, pds, follows, calls, failFollows, failProfiles, logs, relay: null };
  h.f = createFriends({
    store,
    now: () => clock.t,
    sleep: async () => {},
    log: (level, msg, fields) => logs.push({ level, msg, fields }),
    listRecentLogs: async (d, limit) => {
      calls.catchups.push(d);
      const all = [...(pds.get(d) ?? [])].sort((a, b) => (a.rkey < b.rkey ? 1 : -1));
      return { records: all.slice(0, limit), complete: all.length <= limit };
    },
    listReposByCollection: async (cursor) => {
      calls.discovery++;
      if (!h.relay) throw Object.assign(new Error("x"), { name: "Discovery", status: 404 });
      const start = cursor ? Number(cursor) : 0;
      const page = h.relay.slice(start, start + 2);
      return { dids: page, cursor: start + 2 < h.relay.length ? String(start + 2) : undefined };
    },
    fetchFollowsPage: async (viewer, cursor) => {
      calls.follows++;
      if (failFollows.on) throw Object.assign(new Error("x"), { name: "Follows", status: 502 });
      const all = follows.get(viewer) ?? [];
      const start = cursor ? Number(cursor) : 0;
      return { dids: all.slice(start, start + 100), cursor: start + 100 < all.length ? String(start + 100) : undefined };
    },
    fetchProfiles: async (dids) => {
      calls.profiles.push(dids);
      if (failProfiles.on) throw Object.assign(new Error("x"), { name: "Profiles", status: 500 });
      return dids.map((d) => ({ did: d, handle: `p${d.slice(-4)}.bsky.social`, displayName: `Person ${d.slice(-4)}`, avatar: `https://cdn.bsky.app/img/avatar/plain/${d}/bafkx@jpeg` }));
    },
    ...extra,
  });
  return h;
}
// A live commit: the record is on the account's PDS too (as it would be).
function emit(h: Harness, e: JetEvent): void {
  if (e.kind === "commit") {
    const c = e.commit;
    const list = (h.pds.get(c.did) ?? []).filter((r) => r.rkey !== c.rkey);
    if (c.operation !== "delete") list.push({ rkey: c.rkey, value: c.record });
    h.pds.set(c.did, list);
  }
  h.f.onEvent(e);
}

function rowsOf(s: Store, d: string): number {
  // Count through the public API: a throwaway viewer following only `d`.
  const v = "did:plc:countviewerzzzzzzzzzzzz";
  s.setTvlogRowFollows(v, [d]);
  const n = s.friendsCandidates(v, 0, 100000).length;
  s.setTvlogRowFollows(v, []);
  return n;
}

// `viewer` follows exactly `dids` on tvlog (at.stim.tv.follow records in the
// index), and the row's set takes it in (as the follow route does).
function tvFollow(h: Harness, viewer: string, dids: string[]): void {
  const have = h.store.tvFollowing(viewer, 100_000).map((f) => f.did);
  for (const d of have) if (!dids.includes(d)) h.store.applyDelete(viewer, "at.stim.tv.follow", d);
  for (const d of dids) {
    if (have.includes(d) || d === viewer) continue;
    h.store.applyUpsert(viewer, "at.stim.tv.follow", d, `bafy${d.slice(-6)}`, "repo", {
      $type: "at.stim.tv.follow",
      subject: d,
      createdAt: iso(T0),
    });
  }
  h.f.syncTvlogFollows(viewer, true);
}

// --- 1. record validation --------------------------------------------------------------

console.log("deriveNetworkLog: TV only, malformed, dates, oversize");
{
  const ok = deriveNetworkLog(rk(1), rec(), T0);
  check("a fresh TV episode log is kept", ok.ok && ok.row.tmdbId === 1396 && ok.row.season === 1 && ok.row.episode === 1);
  check("numeric tmdbId accepted", deriveNetworkLog(rk(1), rec({ tmdbId: 1396 }), T0).ok);
  const r = (o: Parameters<typeof rec>[0], key: string = rk(1)) => deriveNetworkLog(key, rec(o), T0);
  check("movie -> not-tv", !r({ mediaType: "movie" }).ok && (r({ mediaType: "movie" }) as { reason: string }).reason === "not-tv");
  check("unknown mediaType -> not-tv", (r({ mediaType: "podcast" }) as { reason: string }).reason === "not-tv");
  check("non-string mediaType -> invalid", (r({ mediaType: 5 }) as { reason: string }).reason === "invalid");
  check("oversize mediaType -> invalid", (r({ mediaType: "tv".repeat(20) }) as { reason: string }).reason === "invalid");
  for (const [name, o] of [
    ["tmdbId missing", { tmdbId: "" }],
    ["tmdbId not digits", { tmdbId: "13a6" }],
    ["tmdbId oversize", { tmdbId: "1".repeat(40) }],
    ["tmdbId zero", { tmdbId: "0" }],
    ["tmdbId object", { tmdbId: { x: 1 } }],
    ["season not a number (show-level log)", { season: "1" }],
    ["season negative", { season: -1 }],
    ["episode fractional", { episode: 1.5 }],
    ["episode string", { episode: "3" }],
    ["episode huge", { episode: 1e9 }],
  ] as const) {
    check(`${name} -> invalid`, (r(o as Parameters<typeof rec>[0]) as { reason: string }).reason === "invalid");
  }
  const noSeason = rec() as Record<string, unknown>;
  delete noSeason.season;
  check("season missing (show-level log) -> invalid", (deriveNetworkLog(rk(1), noSeason, T0) as { reason: string }).reason === "invalid");
  check("not an object -> invalid", (deriveNetworkLog(rk(1), "x", T0) as { reason: string }).reason === "invalid");
  check("array record -> invalid", (deriveNetworkLog(rk(1), [], T0) as { reason: string }).reason === "invalid");
  check("bad rkey -> invalid", (deriveNetworkLog("../etc", rec(), T0) as { reason: string }).reason === "invalid");
  check("oversize rkey -> invalid", (deriveNetworkLog("a".repeat(65), rec(), T0) as { reason: string }).reason === "invalid");
  const badDate = { ...rec(), watchedAt: "yesterday" };
  check("unparseable watchedAt -> invalid", (deriveNetworkLog(rk(1), badDate, T0) as { reason: string }).reason === "invalid");
  const longDate = { ...rec(), createdAt: `${iso(T0)}${" ".repeat(100)}` };
  check("oversize createdAt -> invalid", (deriveNetworkLog(rk(1), longDate, T0) as { reason: string }).reason === "invalid");
  const noCreated = { ...rec() } as Record<string, unknown>;
  delete noCreated.createdAt;
  check("missing createdAt -> invalid", (deriveNetworkLog(rk(1), noCreated, T0) as { reason: string }).reason === "invalid");
  const future = deriveNetworkLog(rk(1), rec({ created: T0 + 30 * DAY, watched: T0 + 30 * DAY }), T0);
  check("createdAt in the future is clamped to when it was seen", future.ok && future.row.createdMs === T0, future);
  const skew = deriveNetworkLog(rk(1), rec({ created: T0 + 2 * MIN }), T0);
  check("a little clock skew is allowed", skew.ok && skew.row.createdMs === T0 + 2 * MIN);
  check("older than the 30-day window -> too-old", (r({ created: T0 - 31 * DAY }) as { reason: string }).reason === "too-old");
  check("retention is 30 days, cap 30 per account", RETENTION_MS === 30 * DAY && PER_ACCOUNT_CAP === 30);
  check("catch-up reads one page of 20", LIMITS.catchupRecords === 20);
  check("tags never reach the row; the public note does, cleaned and capped", (() => {
    const v = deriveNetworkLog(rk(1), rec({ note: "  my\u0007 public note  " }), T0);
    const big = deriveNetworkLog(rk(1), { ...rec(), note: "x".repeat(40_000) }, T0);
    const none = deriveNetworkLog(rk(1), rec(), T0);
    return (
      v.ok && v.row.note === "my public note" && !JSON.stringify(v.row).includes("secret-tag") &&
      big.ok && big.row.note?.length === 30_000 && none.ok && none.row.note === null
    );
  })());
  check("a non-string note is dropped", (() => {
    const v = deriveNetworkLog(rk(1), { ...rec(), note: { evil: true } }, T0);
    return v.ok && v.row.note === null;
  })());
}

console.log("import / backfill exclusion");
{
  const r = (o: Parameters<typeof rec>[0]) => deriveNetworkLog(rk(1), rec(o), T0);
  check("watched 8 days before it was logged -> backfill", (r({ created: T0 - HOUR, watched: T0 - HOUR - 8 * DAY }) as { reason: string }).reason === "backfill");
  check("watched 6 days before it was logged -> kept", r({ created: T0 - HOUR, watched: T0 - HOUR - 6 * DAY }).ok);
  check("gap is 7 days", BACKFILL_GAP_MS === 7 * DAY);
  check("month precision -> backfill", (r({ precision: "month" }) as { reason: string }).reason === "backfill");
  check("year precision -> backfill", (r({ precision: "year" }) as { reason: string }).reason === "backfill");
  const day = r({ precision: "day" });
  check("day precision -> kept", day.ok && day.row.watchedAtPrecision === "day");
  check("non-string precision -> invalid", (r({ precision: 3 }) as { reason: string }).reason === "invalid");
}

// --- 2. collapse + cap ------------------------------------------------------------------

console.log("collapse rule");
{
  const A = did(1);
  const B = did(2);
  const L = (d: string, n: number, tmdb: number, s: number, e: number, ms: number): FriendLog => ({ did: d, rkey: rk(n), tmdbId: tmdb, season: s, episode: e, createdMs: ms });
  // Newest first. A binges show 1 (3 eps over 2h), B in between, then A another show, then A show 1 again.
  const logs = [
    L(A, 10, 1, 1, 3, T0 - 1 * MIN),
    L(B, 9, 2, 4, 1, T0 - 2 * MIN),
    L(A, 8, 1, 1, 2, T0 - 1 * HOUR),
    L(A, 7, 1, 1, 1, T0 - 2 * HOUR),
    L(A, 6, 3, 2, 5, T0 - 3 * HOUR),
    L(A, 5, 1, 1, 1, T0 - 4 * HOUR), // same show again after another show: a new item
    L(B, 4, 2, 3, 9, T0 - 30 * HOUR), // B, same show, but > 1 day after their newest: new item
    L(B, 3, 2, 3, 9, T0 - 31 * HOUR), // rewatch of the same episode: one distinct episode
  ];
  const items = collapseFriendsItems(logs);
  const shape = items.map((i) => `${i.did === A ? "A" : "B"}:${i.tmdbId}:S${i.season}E${i.episode}x${i.episodes}`);
  check("another friend's log in between doesn't split a run", shape[0] === "A:1:S1E3x3", shape);
  check("the newest episode and time lead the item", items[0].createdMs === T0 - MIN);
  check("own log of another show splits it", shape.join() === "A:1:S1E3x3,B:2:S4E1x1,A:3:S2E5x1,A:1:S1E1x1,B:2:S3E9x1", shape);
  check("more than a day apart: separate items; repeats count once", items[4].episodes === 1);
  check("label: single", friendsWhat(items[1]) === "S4E1");
  check("label: collapsed", friendsWhat(items[0]) === "3 eps");
  // Span is measured from the item's newest log.
  const span = collapseFriendsItems([L(A, 3, 1, 1, 3, T0), L(A, 2, 1, 1, 2, T0 - 20 * HOUR), L(A, 1, 1, 1, 1, T0 - 25 * HOUR)]);
  check("a run longer than a day starts a new item", span.length === 2 && span[0].episodes === 2, span.map((i) => i.episodes));
}

console.log("10-item cap: 2 friends vs 30 friends");
{
  const two: FriendLog[] = [];
  for (let i = 0; i < 40; i++) two.push({ did: did(i % 2), rkey: rk(100 - i), tmdbId: 100 + i, season: 1, episode: 1, createdMs: T0 - i * HOUR });
  const a = collapseFriendsItems(two);
  check("2 friends, 40 different shows -> 10 items between them", a.length === FRIENDS_MAX && new Set(a.map((i) => i.did)).size === 2);
  const thirty: FriendLog[] = [];
  for (let i = 0; i < 30; i++) for (let j = 0; j < 3; j++) thirty.push({ did: did(i), rkey: rk(1000 - i * 3 - j), tmdbId: 500 + i * 3 + j, season: 1, episode: 1, createdMs: T0 - (i * 3 + j) * MIN });
  const b = collapseFriendsItems(thirty);
  check("30 friends -> the 10 newest only", b.length === 10 && b[0].createdMs === T0 && b[9].createdMs === T0 - 9 * MIN);
  const binge: FriendLog[] = [];
  for (let i = 0; i < 25; i++) binge.push({ did: did(1), rkey: rk(50 - i), tmdbId: 7, season: 2, episode: 25 - i, createdMs: T0 - i * 10 * MIN });
  binge.push({ did: did(2), rkey: rk(1), tmdbId: 8, season: 1, episode: 1, createdMs: T0 - 5 * HOUR });
  const c = collapseFriendsItems(binge);
  check("a 25-episode binge is one item; the other friend still shows", c.length === 2 && c[0].episodes === 25 && c[1].tmdbId === 8);
}

console.log("profile fields");
{
  const p = deriveProfile({ did: did(1), handle: "Alice.bsky.social", displayName: "  Al\u0000ice‮  ", avatar: "https://cdn.bsky.app/img/avatar/plain/x/y@jpeg" });
  check("profile: handle lowercased, name cleaned, cdn avatar kept", p?.handle === "alice.bsky.social" && p?.displayName === "Alice" && !!p?.avatar, p);
  const q = deriveProfile({ did: did(1), handle: "handle.invalid", displayName: "x".repeat(500), avatar: "https://evil.example/a.png" });
  check("profile: invalid handle dropped, name capped, foreign avatar dropped", q?.handle === null && q?.displayName?.length === 64 && q?.avatar === null, q);
  check("profile: bad DID -> null", deriveProfile({ did: "not-a-did" }) === null);
  check("name: display name, else the handle as a name (handleAsName), else none", friendName(p) === "Alice" && friendName({ did: did(1), handle: "h.bsky.social", displayName: null, avatar: null }) === "h" && friendName({ did: did(1), handle: "sims.computer", displayName: null, avatar: null }) === "sims.computer" && friendName({ did: did(1), handle: null, displayName: null, avatar: null }) === null);
}

// --- 3. the index: create / update / delete ----------------------------------------------------

console.log("network feed: create / update / delete (only followed accounts are stored)");
{
  const h = harness();
  const V = did(900);
  const A = did(1);
  const X = did(2); // nobody follows X
  tvFollow(h, V, [A]);
  await h.f.settle();
  emit(h, commit(X, rk(1), "create", rec()));
  check("an unfollowed account's log is not stored", h.store.networkCounts().rows === 0);
  check("...but the account is known (idle, no catch-up)", h.store.networkCounts().accounts === 2 && !h.calls.catchups.includes(X));
  emit(h, commit(A, rk(1), "create", rec({ tmdbId: "100" })));
  await h.f.settle();
  check("a followed account's log is stored", rowsOf(h.store, A) === 1);
  check("first sight of a followed account queues one catch-up", h.calls.catchups.filter((d) => d === A).length === 1, h.calls.catchups.length);
  emit(h, commit(A, rk(1), "create", rec({ tmdbId: "100" })));
  check("a replayed create is a no-op", rowsOf(h.store, A) === 1);
  emit(h, commit(A, rk(1), "update", rec({ tmdbId: "100", episode: 2 })));
  check("an update replaces the row", h.store.friendsCandidates(V, 0, 10)[0]?.episode === 2);
  emit(h, commit(A, rk(1), "update", rec({ tmdbId: "100", precision: "year" })));
  check("an update into a backfill removes the row", rowsOf(h.store, A) === 0);
  emit(h, commit(A, rk(2), "create", rec({ tmdbId: "101" })));
  emit(h, commit(A, rk(2), "delete", null));
  check("a delete removes the row", rowsOf(h.store, A) === 0);
  emit(h, commit(A, rk(3), "create", rec({ mediaType: "movie" })));
  check("a movie log is never stored", rowsOf(h.store, A) === 0);
  const before = counterTotals()["network.invalid"];
  emit(h, commit(A, rk(4), "create", { garbage: true }));
  emit(h, commit("did:evil:x", rk(5), "create", rec()));
  check("malformed records / DIDs are counted invalid", counterTotals()["network.invalid"] - before === 2);
  emit(h, { kind: "commit", commit: { ...(commit(A, rk(6), "create", rec()) as Extract<JetEvent, { kind: "commit" }>).commit, collection: "social.popfeed.feed.listItem" } });
  check("another collection is ignored", rowsOf(h.store, A) === 0);
  // A burst past the per-account cap trims back.
  for (let i = 0; i < 80; i++) emit(h, commit(A, rk(100 + i), "create", rec({ tmdbId: String(1000 + i), created: T0 - (80 - i) * MIN })));
  const n = rowsOf(h.store, A);
  check("a burst stays within cap + slack", n <= PER_ACCOUNT_CAP + 20, n);
  const newest = h.store.friendsCandidates(V, 0, 1)[0];
  check("...keeping the newest", newest?.tmdbId === 1079, newest);
}

console.log("retention: 30 days, cap, unfollowed accounts");
{
  const h = harness();
  const V = did(900);
  const A = did(1);
  const B = did(2);
  tvFollow(h, V, [A, B]);
  for (let i = 0; i < 40; i++) emit(h, commit(A, rk(i), "create", rec({ tmdbId: String(i + 1), created: T0 - (40 - i) * HOUR })));
  emit(h, commit(B, rk(1), "create", rec({ created: T0 - 2 * DAY })));
  await h.f.settle();
  check("live inserts stay within cap + slack", rowsOf(h.store, A) <= PER_ACCOUNT_CAP + 20, rowsOf(h.store, A));
  h.clock.t = T0 + HOUR;
  h.f.prune();
  check("per-account cap applied by prune", rowsOf(h.store, A) === PER_ACCOUNT_CAP, rowsOf(h.store, A));
  h.clock.t = T0 + 29 * DAY;
  h.f.prune();
  check("B's 2-day-old row (31 days by now) is pruned", rowsOf(h.store, B) === 0);
  check("A keeps only rows inside the window", rowsOf(h.store, A) === 24, rowsOf(h.store, A));
  // Unfollowed: A drops out of the only list -> rows go, account back to idle.
  tvFollow(h, V, []);
  h.f.prune();
  check("rows of accounts nobody follows any more are dropped", h.store.networkCounts().rows === 0);
  h.pds.set(A, [{ rkey: rk(500), value: rec({ created: h.clock.t - HOUR }) }]);
  tvFollow(h, V, [A]);
  await h.f.settle();
  check("following again catches the account up lazily", rowsOf(h.store, A) === 1, rowsOf(h.store, A));
}

console.log("catch-up: one page of 20, window only, deletes reconciled");
{
  const h = harness();
  const V = did(900);
  const A = did(1);
  const OLD = did(3);
  const recs: { rkey: string; value: unknown }[] = [];
  for (let i = 0; i < 60; i++) recs.push({ rkey: rk(i), value: rec({ tmdbId: String(i + 1), created: T0 - (60 - i) * DAY / 2 }) });
  h.pds.set(A, recs);
  h.pds.set(OLD, [{ rkey: rk(1), value: rec({ created: T0 - 40 * DAY }) }]);
  // Known from discovery, then followed.
  h.relay = [A, OLD, did(4), did(5), did(6)];
  await h.f.discover(true);
  check("discovery learns accounts but catches nobody up", h.store.networkCounts().accounts === 5 && h.calls.catchups.length === 0);
  tvFollow(h, V, [A, OLD]);
  await h.f.settle();
  check("only followed known accounts are caught up", h.calls.catchups.length === 2 && !h.calls.catchups.includes(did(4)));
  const n = rowsOf(h.store, A);
  check("one page of 20 newest, only those inside 30 days kept", n === 20, n);
  check("an account whose newest log is older than 30 days stores nothing", rowsOf(h.store, OLD) === 0);
  // A record deleted on the PDS while we weren't listening.
  h.pds.set(A, recs.filter((r) => r.rkey !== rk(59)));
  await h.f.catchUp(A);
  check("a catch-up removes a row deleted on the PDS", !h.store.friendsCandidates(V, 0, 100).some((l) => l.rkey === rk(59)));
  check("discovery runs at most daily", (await h.f.discover()) === 0 && h.calls.discovery === 3);
  // A failing relay (endpoint unsupported) is tolerated.
  const h2 = harness();
  await h2.f.discover(true);
  check("an unavailable relay is logged, not thrown", h2.logs.some((l) => (l as { msg: string }).msg.includes("relay discovery failed")));
}

// --- 4. follows cache ---------------------------------------------------------------------

console.log("Bluesky follows cache (opted-in viewers only): TTL, failure, cap, one fetch at a time");
{
  const h = harness();
  const V = did(900);
  const many = Array.from({ length: 6000 }, (_, i) => did(10_000 + i));
  h.follows.set(V, many);
  check("not opted in: state off, nothing fetched", h.f.followsState(V) === "off" && h.calls.follows === 0);
  check("...refreshFollows fetches nothing either", (await h.f.refreshFollows(V)) === false && h.calls.follows === 0);
  h.store.setBskySuggest(V, true, T0);
  check("no list: state none, fetch started", h.f.followsState(V) === "none");
  check("a second call joins the one in flight", h.f.followsState(V) === "none");
  await h.f.settle();
  const meta = h.store.followList(V);
  check("capped at 5,000 follows (50 pages), marked truncated", meta?.follows === 5000 && meta.truncated === true && h.calls.follows === 50, meta);
  h.calls.follows = 0;
  check("fresh within 6 h: no fetch", h.f.followsState(V) === "fresh" && h.calls.follows === 0);
  h.clock.t = T0 + 6 * HOUR + 1;
  h.failFollows.on = true;
  check("stale after 6 h: background refresh", h.f.followsState(V) === "stale");
  await h.f.settle();
  check("a failed refresh keeps the old list", h.store.followList(V)?.follows === 5000 && h.calls.follows === 1);
  h.f.followsState(V);
  await h.f.settle();
  check("...and isn't retried before 15 min", h.calls.follows === 1);
  h.clock.t += 15 * MIN;
  h.failFollows.on = false;
  h.follows.set(V, [did(1), V]);
  h.f.followsState(V);
  await h.f.settle();
  check("retried after 15 min; the viewer's own DID is dropped", h.store.followList(V)?.follows === 1);
  // One fetch chain at a time across viewers.
  let inFlight = 0;
  let peak = 0;
  const h3 = harness({
    fetchFollowsPage: async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight--;
      return { dids: [did(1)] };
    },
  });
  for (let i = 0; i < 10; i++) {
    h3.store.setBskySuggest(did(800 + i), true, T0);
    h3.f.followsState(did(800 + i));
  }
  await h3.f.settle();
  check("follow lists of 10 viewers are read one at a time", peak === 1 && h3.store.networkCounts().followLists === 10, peak);
  h3.clock.t = T0 + 31 * DAY;
  h3.f.prune();
  check("lists of viewers not seen for 30 days are dropped", h3.store.networkCounts().followLists === 0);
  check("...their opt-in stays (read again on their next visit)", h3.store.bskySuggest(did(800)) === "on");
}

// --- 5. the row: query, viewer excluded, profiles ------------------------------------------------

console.log("the row: query, viewer excluded, profiles only for shown accounts");
{
  const h = harness();
  const V = did(900);
  const friends = [did(1), did(2)];
  tvFollow(h, V, [...friends, V]);
  // The viewer's own logs (they're followed by someone else too) must not show.
  tvFollow(h, did(901), [V]);
  emit(h, commit(V, rk(999), "create", rec({ tmdbId: "999", created: T0 - MIN })));
  for (let i = 0; i < 30; i++) emit(h, commit(friends[i % 2], rk(i), "create", rec({ tmdbId: String(10 + i), created: T0 - (30 - i) * HOUR })));
  // A known account nobody follows, with live logs: never fetched.
  emit(h, commit(did(3), rk(1), "create", rec()));
  await h.f.settle();
  // Every account seen with tvlog records is a member of the directory
  // (the search's Members scope): housekeeping (the first stream event ran
  // it) fetched their public profiles, batched, followed or not.
  const viaDirectory = h.calls.profiles.flat();
  check("members' profiles come with the directory's refresh, batched", friends.every((d) => viaDirectory.includes(d)) && viaDirectory.includes(did(3)) && h.calls.profiles.every((b) => b.length <= 25), h.calls.profiles);
  h.calls.profiles = [];
  const first = h.f.rowFor(V);
  check("first render: the authors' profiles are already cached", first.length > 0);
  await h.f.settle();
  check("no fetch of its own for the row", h.calls.profiles.length === 0, h.calls.profiles);
  const row = h.f.rowFor(V);
  check("2 friends -> 10 items", row.length === 10, row.length);
  check("the viewer's own log is excluded", !row.some((i) => i.tmdbId === 999));
  check("newest first", row[0].tmdbId === 39 && row.every((x, i) => i === 0 || row[i - 1].createdMs >= x.createdMs));
  check("names and avatars attached", row.every((i) => i.name.startsWith("Person") && i.avatar?.startsWith("https://cdn.bsky.app/")));
  h.calls.profiles = [];
  h.f.rowFor(V);
  await h.f.settle();
  check("cached profiles are not re-fetched within 24 h", h.calls.profiles.length === 0);
  h.clock.t = T0 + 25 * HOUR;
  h.failProfiles.on = true;
  const stale = h.f.rowFor(V);
  await h.f.settle();
  check("stale profile shown while refreshing; a failed refresh keeps it", stale.length === 10 && h.calls.profiles.length === 1 && h.f.rowFor(V).length === 10);
  // rowWithin: just followed on tvlog, catch-up in flight.
  const h4 = harness();
  const W = did(700);
  h4.store.networkAccountSeen(did(1), T0);
  h4.pds.set(did(1), [{ rkey: rk(1), value: rec({ created: T0 - HOUR }) }]);
  tvFollow(h4, W, [did(1)]);
  const quick = await h4.f.rowWithin(W, 1000);
  check("first visit: bounded, never throws (row only if catch-up + profile land in time)", quick.length <= 1);
  await h4.f.settle();
  const next = await h4.f.rowWithin(W, 1000);
  check("next visit: the row (profile awaited within the budget)", next.length === 1, next.length);
  const h5 = harness({ fetchFollowsPage: () => new Promise(() => {}) });
  h5.follows.set(did(701), [did(1)]);
  const t = Date.now();
  const none = await h5.f.rowWithin(did(701), 50);
  check("following nobody on tvlog: no row, no wait, no Bluesky read", none.length === 0 && Date.now() - t < 500 && h5.calls.follows === 0);
}

console.log("gap policy (onGap) and cursor");
{
  const h = harness();
  const V = did(900);
  tvFollow(h, V, [did(1), did(2)]);
  h.store.networkAccountSeen(did(1), T0);
  h.store.networkAccountSeen(did(3), T0); // not followed
  h.store.markNetworkCatchup(did(1), true, T0);
  h.calls.catchups = [];
  h.f.onGap(T0 * 1000);
  await h.f.settle();
  check("a gap resumes from now (cursor saved at once)", h.store.getState("network.cursor_us") === String(T0 * 1000));
  check("...and re-catches-up followed known accounts only", h.calls.catchups.length === 2 && !h.calls.catchups.includes(did(3)), h.calls.catchups.length);
  h.f.saveCursor(T0 * 1000 + 1);
  check("cursor writes are throttled", h.store.getState("network.cursor_us") === String(T0 * 1000));
  h.f.flushCursor();
  check("...and flushed", h.store.getState("network.cursor_us") === String(T0 * 1000 + 1));
}

console.log("the collection-only socket (fake WebSocket)");
{
  const opened: string[] = [];
  class FakeWS {
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: ((e: { code: number }) => void) | null = null;
    onerror: (() => void) | null = null;
    url: string;
    constructor(url: string) {
      this.url = url;
      opened.push(url);
      setTimeout(() => this.onopen?.(), 1);
    }
    close() {}
  }
  const orig = (globalThis as { WebSocket?: unknown }).WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = FakeWS;
  try {
    let gapAt: number | null = null;
    const events: JetEvent[] = [];
    const mk = (cursor: number | null) =>
      createJetstream({
        hosts: ["wss://jet.example"],
        collections: ["at.stim.tv.log"],
        dids: null,
        kinds: ["commit"],
        counters: { messages: "network.messages", bytes: "network.bytes", handleMs: "network.handleMs", unparseable: "network.unparseable", handlerErrors: "network.handlerErrors", connects: "network.connects", reconnects: "network.reconnects" },
        loadCursor: () => cursor,
        saveCursor: () => {},
        onEvent: (e) => events.push(e),
        onGap: (t) => {
          gapAt = t;
        },
      });
    resetCounters();
    const old = mk(Date.now() * 1000 - 30 * 3600 * 1e6);
    old.start();
    await new Promise((r) => setTimeout(r, 10));
    const u = new URL(opened[0]);
    check("no DID filter, one collection, commits only", u.searchParams.getAll("dids").length === 0 && u.searchParams.getAll("collections").join() === "at.stim.tv.log" && u.searchParams.getAll("kinds").join() === "commit", opened[0]);
    check("a cursor older than the replay window -> no cursor, onGap", !u.searchParams.has("cursor") && gapAt !== null);
    check("socket open without any DIDs (never idles)", old.status().state === "open");
    check("its own counters", counterTotals()["network.connects"] === 1 && counterTotals()["jetstream.connects"] === 0);
    old.stop();
    gapAt = null;
    const recent = Date.now() * 1000 - 60e6;
    const r = mk(recent);
    r.start();
    await new Promise((res) => setTimeout(res, 10));
    const u2 = new URL(opened[1]);
    check("a recent cursor resumes 5 s before it, no gap", u2.searchParams.get("cursor") === String(recent - 5e6) && gapAt === null);
    r.stop();
  } finally {
    (globalThis as { WebSocket?: unknown }).WebSocket = orig;
  }
}

console.log("collapse at the candidate boundary");
{
  const h = harness({ limits: { candidates: 10 } });
  const V = did(900);
  const A = did(1);
  tvFollow(h, V, [A]);
  const run = Array.from({ length: 25 }, (_, i) => ({ rkey: rk(i), tmdbId: 5, season: 1, episode: i + 1, watchedMs: T0 - (25 - i) * 5 * MIN, watchedAtPrecision: null, createdMs: T0 - (25 - i) * 5 * MIN }));
  h.store.networkCatchUp(A, run as never, run.map((r) => r.rkey), true, T0, 1000);
  h.store.upsertNetworkProfiles([{ did: A, handle: "a.bsky.social", displayName: "A", avatar: null }], [], T0);
  const row = h.f.rowFor(V);
  check("a run longer than the first candidate read is counted whole", row.length === 1 && row[0].episodes === 25, row.map((r) => r.episodes));
}

console.log("guarded fetch: stranger-chosen URLs (SSRF, DNS pinning, redirects)");
{
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "100.64.0.1", "100.127.255.254", "169.254.169.254", "0.0.0.0", "0.1.2.3", "224.0.0.1", "255.255.255.255",
    "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:100.64.1.1", "::ffff:c0a8:101", "64:ff9b::a00:1", "2002:c0a8:101::1", "::127.0.0.1", "not-an-ip"]) {
    check(`private: ${ip}`, isPrivateAddress(ip));
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "64:ff9b::808:808"]) {
    check(`public: ${ip}`, !isPrivateAddress(ip));
  }
  const refused = (u: string) => {
    try {
      vetUrl(u);
      return false;
    } catch {
      return true;
    }
  };
  check("URL rules: http, IP literals, local names, ports, credentials refused", ["http://pds.example.com", "https://127.0.0.1/", "https://[::1]/", "https://localhost/", "https://nas.local/", "https://box.home.arpa/", "https://x.tailnet.ts.net/", "https://pds.example.com:8443/", "https://u:p@pds.example.com/", "https://intranet/"].every(refused));
  check("URL rules: a normal https host passes", !refused("https://pds.example.com/xrpc/x"));
  const nameOf = async (p: Promise<unknown>) => p.then(() => "ok", (e: { name?: string }) => e?.name ?? "?");
  let lookups = 0;
  check("a hostname resolving to a private address is refused", (await nameOf(guardedGetJson("https://pds.attacker.net/x", { lookup: async () => { lookups++; return [{ address: "192.168.1.10", family: 4 }]; } }))) === "UnsafeHost" && lookups === 1);
  check("...a mixed public + private answer too", (await nameOf(guardedGetJson("https://pds.attacker.net/x", { lookup: async () => [{ address: "8.8.8.8", family: 4 }, { address: "10.0.0.1", family: 4 }] }))) === "UnsafeHost");
  check("...and a v4-mapped v6 private address", (await nameOf(guardedGetJson("https://pds.attacker.net/x", { lookup: async () => [{ address: "::ffff:192.168.1.1", family: 6 }] }))) === "UnsafeHost");
  check("...and no address at all", (await nameOf(guardedGetJson("https://pds.attacker.net/x", { lookup: async () => [] }))) === "UnsafeHost");

  // A real TLS server on loopback with a certificate for a made-up public name.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friends-tls-"));
  const HOST = "pds.tvlog-check.net";
  let tlsOk = false;
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", path.join(dir, "k.pem"), "-out", path.join(dir, "c.pem"), "-days", "1", "-subj", `/CN=${HOST}`, "-addext", `subjectAltName=DNS:${HOST}`], { stdio: "ignore" });
    tlsOk = true;
  } catch {
    console.log("       (openssl unavailable: pinned-connection checks skipped)");
    // CI must not pass by skipping them.
    check("openssl is available (required under CI)", !process.env.CI);
  }
  if (tlsOk) {
    const cert = fs.readFileSync(path.join(dir, "c.pem"), "utf8");
    const seen: { host?: string; sni?: string; path?: string }[] = [];
    const srv = https.createServer({ key: fs.readFileSync(path.join(dir, "k.pem")), cert }, (req, res) => {
      seen.push({ host: req.headers.host, sni: (req.socket as unknown as { servername?: string }).servername, path: req.url });
      if (req.url === "/redirect") {
        res.writeHead(302, { Location: "https://169.254.169.254/latest/meta-data" });
        return res.end();
      }
      if (req.url === "/big") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ x: "y".repeat(5000) }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
    const port = (srv.address() as { port: number }).port;
    // Loopback stands in for "the vetted public address" here; the second
    // answer (never asked for) is a private one a rebinding name would give.
    let calls = 0;
    const lookup = async () => (++calls === 1 ? [{ address: "127.0.0.1", family: 4 }] : [{ address: "10.0.0.66", family: 4 }]);
    const base = { lookup, allowAddress: (ip: string) => ip === "127.0.0.1", ca: cert, ports: [port] };
    const got = await guardedGetJson(`https://${HOST}:${port}/ok`, base).catch((e) => e);
    check("connects to the one vetted address, with one lookup", (got as { ok?: boolean })?.ok === true && calls === 1, { got: String((got as Error)?.name ?? "ok"), calls });
    check("...using the original name for SNI and Host", seen[0]?.sni === HOST && seen[0]?.host === `${HOST}:${port}`, seen[0]);
    calls = 0;
    const redirect = await nameOf(guardedGetJson(`https://${HOST}:${port}/redirect`, base));
    check("a redirect is not followed", redirect === "GuardedRedirect" && seen.length === 2 && calls === 1, { redirect, requests: seen.length });
    calls = 0;
    const big = await nameOf(guardedGetJson(`https://${HOST}:${port}/big`, { ...base, maxBytes: 1000 }));
    check("the body cap holds", big === "GuardedTooLarge", big);
    calls = 0;
    const other = await nameOf(guardedGetJson(`https://other.tvlog-check.net:${port}/ok`, base));
    check("a certificate for another name is refused", other === "Guarded", other);
    srv.close();
  }
  fs.rmSync(dir, { recursive: true, force: true });
  const src = fs.readFileSync(new URL("../src/lib/friends/server.ts", import.meta.url), "utf8");
  check("did:plc resolution only ever calls the fixed PLC directory", /const PLC_DIRECTORY = "https:\/\/plc\.directory";/.test(src) && /guardedGetJson\(`\$\{PLC_DIRECTORY\}\/\$\{did\}`/.test(src) && /if \(!isPlausibleDid\(did\)\) throw/.test(src));
  check("every stranger-chosen fetch is guarded (no plain fetch of a DID document or PDS)", !/fetch\(new URL\(`https:\/\/plc/.test(src) && (src.match(/guardedGetJson\(/g) ?? []).length === 4);
}

console.log("feature flag");
{
  check("on by default", friendsEnabled({}));
  check("TVLOG_FRIENDS=off / 0 / false -> off", !friendsEnabled({ TVLOG_FRIENDS: "off" }) && !friendsEnabled({ TVLOG_FRIENDS: " OFF " }) && !friendsEnabled({ TVLOG_FRIENDS: "0" }) && !friendsEnabled({ TVLOG_FRIENDS: "false" }));
  const src = fs.readFileSync(new URL("../src/lib/friends/server.ts", import.meta.url), "utf8");
  check("server: off -> no instance (no socket, no fetches, empty row)", /if \(!friendsEnabled\(\)\) return null;/.test(src) && /const f = friends\(\);\s*if \(!f\) return \[\];/.test(src) && /const f = friends\(\);\s*if \(!f \|\| S\.started\) return;/.test(src));
}

console.log("privacy: metrics and health carry no identifiers");
{
  const h = harness();
  const V = did(900);
  tvFollow(h, V, [did(1)]);
  emit(h, commit(did(1), rk(1), "create", rec({ note: "secret note text" })));
  await h.f.settle();
  h.f.rowFor(V);
  await h.f.settle();
  const hh = h.f.health();
  const sample = makeSample({
    ts: T0,
    periodMs: 300_000,
    prevTotals: {},
    totals: counterTotals(),
    gauges: { "friends.knownAccounts": hh.knownAccounts, "rows.networkLogs": hh.rows, "friends.followLists": hh.followLists, "friends.profiles": hh.profiles, "network.open": 1 },
  });
  check("metrics sample: listed keys, numbers only, no identifiers", findIdentifiers(sample).length === 0, findIdentifiers(sample));
  const healthText = JSON.stringify(hh);
  check("health: no DID / handle / at-URI", !/did:|at:\/\/|bsky\.social|secret/.test(healthText) && Object.values(hh).every((v) => v === null || typeof v === "number"), healthText);
  const logText = JSON.stringify(h.logs);
  check("logs: no DID / handle / title / note", !/did:|at:\/\/|bsky\.social|secret|1396/.test(logText), logText.slice(0, 200));
}

console.log("who the row follows: tvlog follows only (core.ts, the one place)");
{
  const h = harness();
  const V = did(7000);
  const A = did(7001); // Bluesky follow only
  const B = did(7002); // tvlog follow
  h.follows.set(V, [A]);
  for (const d of [A, B]) h.store.networkAccountSeen(d, T0);
  tvFollow(h, V, [B]);
  h.f.rowFor(V);
  await h.f.settle();
  check("no outbound getFollows for a viewer who never opted in (row render)", h.calls.follows === 0, h.calls.follows);
  check("B (tvlog follow) is in the row's set; A (Bluesky only) is not", h.store.isFollowed(B) && !h.store.isFollowed(A));
  check("B's catch-up ran", h.calls.catchups.includes(B), h.calls.catchups);
  emit(h, commit(A, rk(1), "create", rec({ created: T0 - MIN })));
  emit(h, commit(B, rk(1), "create", rec({ created: T0 - MIN })));
  const row = h.f.rowFor(V);
  check("the row shows B's log, never A's", row.length === 1 && row[0].did === B, row.map((r) => r.did));
  check("A's log isn't even stored", rowsOf(h.store, A) === 0);
  h.store.applyDelete(V, "at.stim.tv.follow", B);
  h.f.syncTvlogFollows(V, true);
  h.clock.t += 2 * HOUR;
  h.f.prune();
  check("unfollowing B: out of the row's set, B's stored logs pruned", !h.store.isFollowed(B) && rowsOf(h.store, B) === 0 && h.f.rowFor(V).length === 0);
  // Opting in changes nothing about the row: Bluesky follows only suggest.
  h.store.setBskySuggest(V, true, h.clock.t);
  await h.f.refreshFollows(V);
  check("opted in: one Bluesky read", h.calls.follows === 1);
  check("...A is a suggestion only: not tracked (no logs stored), not in the row's set", !h.store.isFollowed(A) && !h.store.hasRowFollows(V));
  check("health counts tvlog follows (a number)", typeof h.f.health().tvlogFollows === "number");
}

console.log("Bluesky suggestions: opt-in, refresh, opt-out deletes, in-flight read discarded");
{
  const h = harness();
  const X = did(7200);
  const A = did(7201); // on tvlog (logs seen)
  const Y = did(7202); // on tvlog (signed in here)
  const Z = did(7203); // not on tvlog
  h.follows.set(X, [A, Y, Z]);
  check("unasked: state null", h.store.bskySuggest(X) === null);
  check("unasked: Find friends' Bluesky list is empty and nothing is fetched", (await h.f.blueskyFollowsOnTvlog(X, 0, 100)).length === 0 && h.calls.follows === 0);
  h.store.setBskySuggest(X, false, T0);
  check("Not now: off, still nothing fetched", h.store.bskySuggest(X) === "off" && h.f.followsState(X) === "off" && h.calls.follows === 0);
  h.store.setBskySuggest(X, true, T0);
  await h.f.refreshFollows(X);
  h.store.upsertAccount({ did: Y, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  h.store.networkAccountSeen(A, h.clock.t);
  const on = await h.f.blueskyFollowsOnTvlog(X, 0, 100);
  check("Bluesky follows on tvlog: A (logs seen) and Y (signed in), not Z", on.includes(A) && on.includes(Y) && !on.includes(Z) && on.length === 2, on);
  check("fresh within 6 h: a visit doesn't re-read", h.f.followsState(X) === "fresh" && h.calls.follows === 1);
  h.clock.t += 6 * HOUR + 1;
  check("stale after 6 h: re-read on a visit", h.f.followsState(X) === "stale");
  await h.f.settle();
  check("...once", h.calls.follows === 2);
  // Stop: the list goes at once.
  h.store.setBskySuggest(X, false, h.clock.t);
  check("Stop suggesting: stored Bluesky list and its fetch time deleted", h.store.followList(X) === null && h.store.blueskyFollowsOnTvlog(X, 100).length === 0 && h.store.bskySuggest(X) === "off");
  check("...and no refreshes after", h.f.followsState(X) === "off" && h.calls.follows === 2);
  // A read in flight when they stop writes nothing.
  let release: () => void = () => {};
  const h2 = harness({
    fetchFollowsPage: async () => {
      await new Promise<void>((r) => (release = r));
      return { dids: [A] };
    },
  });
  h2.store.setBskySuggest(X, true, T0);
  const p = h2.f.refreshFollows(X);
  await new Promise((r) => setTimeout(r, 0));
  h2.store.setBskySuggest(X, false, T0);
  release();
  check("a read finishing after Stop stores nothing", (await p) === false && h2.store.followList(X) === null && h2.store.blueskyFollowsOnTvlog(X, 100).length === 0);
  const src = fs.readFileSync(new URL("../src/app/page.tsx", import.meta.url), "utf8");
  check("home: no follows read of its own (only via the opt-in-gated core)", !/getFollows|fetchFollowsPage|refreshFollows/.test(src));
}

console.log("suggested people: followers + opted-in Bluesky follows on tvlog, minus followed and hidden; person only");
{
  const h = harness();
  const V = did(7300);
  const F = did(7301); // follows V on tvlog
  const A = did(7302); // V's Bluesky follow, on tvlog, with logs (never shown)
  const B = did(7303); // V's Bluesky follow, on tvlog, already followed by V
  const N = did(7304); // V's Bluesky follow, not on tvlog
  tvFollow(h, F, [V]);
  tvFollow(h, V, [B]);
  for (const d of [A, B]) h.store.networkAccountSeen(d, T0);
  let s = await h.f.suggestionsWithin(V, 1000);
  check("not opted in: only the follower, no Bluesky read", s.length === 1 && s[0].did === F && s[0].followsYou && h.calls.follows === 0, s.map((x) => x.did));
  h.follows.set(V, [A, B, N]);
  h.store.setBskySuggest(V, true, T0);
  await h.f.refreshFollows(V);
  await h.f.settle();
  emit(h, commit(A, rk(1), "create", rec({ tmdbId: "500", created: T0 - MIN })));
  emit(h, commit(A, rk(2), "create", rec({ tmdbId: "500", episode: 2, created: T0 - 30 * 1000 })));
  check("a suggested person's logs are not stored (activity shows only once followed)", rowsOf(h.store, A) === 0 && !h.store.isFollowed(A));
  s = await h.f.suggestionsWithin(V, 1000);
  check("opted in: A (joined, known) then F (join time unknown); not B (followed), not N (not here)", s.length === 2 && s[0].did === A && s[1].did === F, s.map((x) => x.did));
  check("a suggestion carries the person only (no activity)", !("item" in s[0]) && s[0].name.length > 0 && s[0].joinedAt === T0);
  check("joined within 14 days: \"Just joined\"", s[0].justJoined === true);
  h.store.dismissSuggestion(V, A, T0);
  s = await h.f.suggestionsWithin(V, 1000);
  check("pressed: A is gone for good", s.length === 1 && s[0].did === F);
  const NEW = did(7305);
  h.store.networkAccountSeen(NEW, T0 + HOUR);
  h.follows.set(V, [A, B, N, NEW]);
  h.clock.t += 6 * HOUR + 1;
  h.f.followsState(V);
  await h.f.settle();
  s = await h.f.suggestionsWithin(V, 1000);
  check("a NEW person joining later appears on its own, first (newest joined); hidden ones stay hidden", s[0]?.did === NEW && !s.some((x) => x.did === A), s.map((x) => x.did));
  tvFollow(h, V, [B, NEW]);
  s = await h.f.suggestionsWithin(V, 1000);
  check("following them moves them out of suggestions", !s.some((x) => x.did === NEW));
  for (let i = 0; i < 8; i++) tvFollow(h, did(7400 + i), [V]);
  check("capped at 5 by default", (await h.f.suggestionsWithin(V, 1000)).length === 5);
  for (let i = 0; i < 8; i++) tvFollow(h, did(7400 + i), []);
  h.store.setBskySuggest(V, false, h.clock.t);
  s = await h.f.suggestionsWithin(V, 1000);
  check("opted out: back to followers only", s.length === 1 && s[0].did === F);
  check("dismissals survive opting out", h.store.dismissedSuggestions(V).has(A));
  const hh = h.f.health();
  check("health: opt-ins and dismissals as counts", hh.bskySuggestOn === 0 && hh.dismissedSuggestions === 1);
  const OLDM = did(7700);
  h.store.networkAccountSeen(OLDM, h.clock.t - 20 * DAY);
  h.follows.set(V, [A, B, N, NEW, OLDM]);
  h.store.setBskySuggest(V, true, h.clock.t);
  await h.f.refreshFollows(V);
  const old = (await h.f.suggestionsWithin(V, 1000)).find((x) => x.did === OLDM);
  check("a member who joined 20 days ago is not \"Just joined\" (On tvlog)", old !== undefined && old.justJoined === false, old);
  h.store.setBskySuggest(V, false, h.clock.t);
  // One-shot: a square expires 7 days after it was first shown.
  h.clock.t = T0 + 7 * DAY - MIN;
  check("still shown just under 7 days after first shown", (await h.f.suggestionsWithin(V, 1000)).some((x) => x.did === F));
  h.clock.t = T0 + 7 * DAY + MIN;
  check("gone 7 days after it was first shown", !(await h.f.suggestionsWithin(V, 1000)).some((x) => x.did === F));
  const G = did(7600);
  tvFollow(h, G, [V]);
  check("a newly arrived follower still gets their square", (await h.f.suggestionsWithin(V, 1000)).some((x) => x.did === G));
  h.store.dismissSuggestion(V, G, h.clock.t);
  check("pressing a square (open / Follow / x) ends it", !(await h.f.suggestionsWithin(V, 1000)).some((x) => x.did === G));
}

console.log("/activity: paging over the collapsed window (no run split or repeated)");
{
  const h = harness();
  const V = did(7800);
  const A = did(7801);
  const B = did(7802);
  tvFollow(h, V, [A, B]);
  await h.f.settle();
  // A binges show 1 (5 eps over 2 h) while B logs singles in between; then more.
  for (let i = 0; i < 5; i++) emit(h, commit(A, rk(100 + i), "create", rec({ tmdbId: "1", episode: i + 1, created: T0 - 3 * HOUR + i * 30 * MIN })));
  for (let i = 0; i < 6; i++) emit(h, commit(B, rk(200 + i), "create", rec({ tmdbId: String(10 + i), created: T0 - 3 * HOUR + i * 25 * MIN + 1 })));
  for (let i = 0; i < 4; i++) emit(h, commit(A, rk(300 + i), "create", rec({ tmdbId: String(20 + i), created: T0 - 2 * DAY - i * HOUR })));
  const keys: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page = h.f.activityPage(V, cursor, 2);
    check(`page ${pages + 1}: at most 2 items`, page.items.length <= 2);
    keys.push(...page.items.map((i) => i.key));
    cursor = page.next;
    pages++;
  } while (cursor && pages < 50);
  const all = collapseFriendsItems(h.store.friendsCandidates(V, h.clock.t - RETENTION_MS, 10_000), Number.POSITIVE_INFINITY, -1);
  check("pages together are exactly the collapsed window, in order", JSON.stringify(keys) === JSON.stringify(all.map((i) => i.key)), { keys: keys.length, all: all.length });
  check("no item repeated across pages", new Set(keys).size === keys.length);
  check("the page doesn't group: A's 5-episode binge is 5 entries of 1", all.filter((i) => i.did === A && i.tmdbId === 1).length === 5 && all.every((i) => i.episodes === 1));
  check("...while the home row still shows it as one run card", collapseFriendsItems(h.store.friendsCandidates(V, h.clock.t - RETENTION_MS, 10_000)).filter((i) => i.did === A && i.tmdbId === 1).length === 1);
  check("the last page says there is no more", h.f.activityPage(V, cursor, 2).items.length === 0 || cursor === null);
  check("someone following nobody: empty, no cursor", h.f.activityPage(did(7899), null, 30).items.length === 0 && h.f.activityPage(did(7899), null, 30).next === null);
  // Home cards link to /activity#<anchor>: the same run has the same key in
  // the row and on the page, and every row item is on the page's first page.
  h.f.rowFor(V);
  await h.f.settle();
  const rowKeys = h.f.rowFor(V).map((i) => i.key);
  const firstPage = new Set(h.f.activityPage(V, null, 30).items.map((i) => activityAnchor(i.key)));
  check("every home row item's anchor (a run card's newest log) is an entry on /activity's first page", rowKeys.length > 0 && rowKeys.every((k) => firstPage.has(activityAnchor(k))), rowKeys.length);
  check("anchors are DOM-safe and stable", activityAnchor(`${A}/${rk(1)}`) === activityAnchor(`${A}/${rk(1)}`) && /^a-[A-Za-z0-9_-]+$/.test(activityAnchor(`${A}/${rk(1)}`)));
  const stale = h.f.activityPage(V, `${T0 - DAY}~gone/key`, 30);
  check("a cursor whose item is gone resumes after its time", stale.items.every((i) => i.createdMs < T0 - DAY) && stale.items.length === 4);
}

console.log("/activity notes: who sees which, retention, no text in logs/metrics");
{
  const h = harness();
  const V = did(7900); // viewer
  const M = did(7901); // mutual
  const F = did(7902); // V follows F, F doesn't follow V
  const S = did(7903); // stranger (V doesn't follow)
  tvFollow(h, V, [M, F]);
  tvFollow(h, M, [V]);
  await h.f.settle();
  const before = JSON.stringify(counterTotals());
  emit(h, commit(M, rk(1), "create", rec({ tmdbId: "500", episode: 1, note: "public secret-ish note by M" })));
  emit(h, commit(F, rk(2), "create", rec({ tmdbId: "501", episode: 1, note: "public note by F" })));
  emit(h, commit(S, rk(3), "create", rec({ tmdbId: "502", episode: 1, note: "public note by S" })));
  emit(h, commit(F, rk(4), "create", rec({ tmdbId: "501", episode: 2 }))); // no note
  const pub = h.store.networkNotes([{ did: M, rkey: rk(1) }, { did: F, rkey: rk(2) }, { did: S, rkey: rk(3) }, { did: F, rkey: rk(4) }]);
  check("public notes: kept for followed accounts (M, F); a stranger's log isn't stored at all", pub.get(`${M}/${rk(1)}`)?.startsWith("public") === true && pub.has(`${F}/${rk(2)}`) && !pub.has(`${S}/${rk(3)}`) && !pub.has(`${F}/${rk(4)}`));
  // Friends-only notes (metadata; their text comes from the author's space with the viewer's credential).
  for (const [who, rkey] of [[M, rk(1)], [F, rk(2)]] as const) h.store.setFriendNote(who, rkey, { tmdbId: "500", season: 1, episode: 1, updatedMs: T0 });
  const fr = h.store.friendNotesForLogs(V, [{ did: M, rkey: rk(1) }, { did: F, rkey: rk(2) }, { did: S, rkey: rk(3) }]);
  check("friends-only notes: only a current mutual's (M), not a one-way follow (F) or a stranger", fr.length === 1 && fr[0].did === M, fr.map((r) => r.did));
  h.store.applyDelete(M, "at.stim.tv.follow", V);
  check("...and not once the mutual unfollows", h.store.friendNotesForLogs(V, [{ did: M, rkey: rk(1) }]).length === 0);
  // No spoiler gating: whether the viewer logged the episode changes nothing (the note shows inline).
  h.store.applyUpsert(V, "at.stim.tv.log", rk(50), "bafyv", "repo", { tmdbId: "500", mediaType: "tv", season: 1, episode: 1, watchedAt: iso(T0) });
  // The activity page carries the run's member logs, so notes attach per episode.
  const page = h.f.activityPage(V, null, 30);
  const fItem = page.items.find((i) => i.did === F && i.kind === "log");
  check("each episode is its own entry with its own log (for its note)", fItem?.kind === "log" && fItem.episodes === 1 && fItem.members?.length === 1, fItem);
  // Retention: the note goes with its row.
  h.store.applyDelete(V, "at.stim.tv.follow", F);
  h.f.syncTvlogFollows(V, true);
  h.clock.t += 2 * HOUR;
  h.f.prune();
  check("unfollowed: F's rows and their note text are deleted", h.store.networkNotes([{ did: F, rkey: rk(2) }]).size === 0);
  h.clock.t = T0 + 31 * DAY;
  h.f.prune();
  check("older than 30 days: M's note text is deleted with the row", h.store.networkNotes([{ did: M, rkey: rk(1) }]).size === 0);
  const text = JSON.stringify(h.logs) + JSON.stringify(counterTotals()) + JSON.stringify(h.f.health());
  check("no note text in logs, counters or health", !/public note|secret-ish/.test(text) && before.length > 0);
}

console.log("Activity kinds: favorites and public Watchlist adds; bursts, recency, deletes; glyphs without text");
{
  const h = harness();
  const V = did(8000);
  const A = did(8001);
  const S = did(8002); // not followed
  tvFollow(h, V, [A]);
  await h.f.settle();
  const fav = (rkey: string, o: Record<string, unknown>, op: "create" | "update" | "delete" = "create", who = A, at = T0): JetEvent => ({
    kind: "commit",
    commit: { did: who, seq: 0, timeUs: at * 1000, operation: op, collection: "at.stim.tv.favorite", rkey, cid: "bafyf", record: op === "delete" ? null : { $type: "at.stim.tv.favorite", mediaType: "tv", createdAt: iso(at - MIN), ...o } },
  });
  const li = (rkey: string, o: Record<string, unknown>, op: "create" | "update" | "delete" = "create", at = T0): JetEvent => ({
    kind: "commit",
    commit: { did: A, seq: 0, timeUs: at * 1000, operation: op, collection: "at.stim.tv.listItem", rkey, cid: "bafyl", record: op === "delete" ? null : { $type: "at.stim.tv.listItem", creativeWorkType: "tv_show", addedAt: iso(at - MIN), identifiers: { tmdbId: "1396" }, listType: "tv_show_watchlist", ...o } },
  });
  const events = () => h.store.friendsEvents(V, 0, 100);
  h.f.onEvent(fav("tv-1396", { tmdbId: "1396" }));
  check("a followed person's favorite is stored (identifiers and date only)", events().length === 1 && events()[0].kind === "favorite" && events()[0].tmdbId === 1396);
  h.f.onEvent(fav("tv-1396", { tmdbId: "1396" }, "create", S));
  check("a stranger's favorite is not", events().length === 1);
  h.f.onEvent(fav("tv-2316-s3", { tmdbId: "2316", season: 3, createdAt: iso(T0 - 5 * DAY) }));
  check("an old createdAt (an import, the list copy) is not shown", events().length === 1);
  h.f.onEvent(li("3la1", {}));
  check("a public Watchlist add is stored", events().some((e) => e.kind === "watchlist"));
  h.f.onEvent(li("3la2", { listType: "tv_show_watching" }));
  h.f.onEvent(li("3la3", { listType: "custom", listUri: "at://x/at.stim.tv.list/1" }));
  check("other shelves and custom lists are never events", events().filter((e) => e.kind === "watchlist").length === 1);
  h.f.onEvent(li("3la4", { listType: "tv_show_watchlist" }, "update"));
  check("an update onto the Watchlist is not an add", events().filter((e) => e.kind === "watchlist").length === 1);
  h.f.onEvent(li("3la1", { listType: "tv_show_watching" }, "update"));
  check("moved off the Watchlist: the add goes", events().filter((e) => e.kind === "watchlist").length === 0);
  h.f.onEvent(fav("tv-1396", {}, "delete"));
  check("an unfavorite removes the entry", events().length === 0);
  // A burst (an import / bulk action): more than 5 in a minute drops them all.
  for (let i = 0; i < 9; i++) h.f.onEvent(li(`3lb${i}`, { identifiers: { tmdbId: String(100 + i) } }, "create", T0 + i * 1000));
  check("a burst of Watchlist adds is treated as an import: none kept", events().filter((e) => e.kind === "watchlist").length === 0, events().length);
  h.f.onEvent(li("3lc1", { identifiers: { tmdbId: "999" } }, "create", T0 + 10 * MIN));
  check("...a single add later is kept again", events().filter((e) => e.kind === "watchlist").length === 1);
  // Collapse and the page.
  for (const [i, id] of [[1, "11"], [2, "12"], [3, "13"]] as const) h.f.onEvent(fav(`tv-${id}`, { tmdbId: id }, "create", A, T0 + 20 * MIN + i * 5 * MIN));
  const page = h.f.activityPage(V, null, 30);
  const multi = page.items.find((i) => i.kind === "favorite");
  check("one person's favorites within a day collapse into one entry", multi?.kind === "favorite" && multi.subjects.length === 3, multi);
  check("events and logs share the page, newest first", page.items.every((x, i) => i === 0 || page.items[i - 1].createdMs >= x.createdMs));
  // The home row: favorites and public Watchlist adds, each kind its own card.
  const rowEv = h.f.rowEvents(V);
  check("the home row gets favorites and Watchlist adds, as separate cards", rowEv.length === 2 && rowEv.filter((e) => e.kind === "favorite").length === 1 && rowEv.filter((e) => e.kind === "watchlist").length === 1, rowEv);
  check("...the favorites collapsed as on /activity", rowEv.find((e) => e.kind === "favorite")?.subjects.length === 3);
  check("...the row's adds are /activity's adds (the same rows)", JSON.stringify(rowEv.find((e) => e.kind === "watchlist")) === JSON.stringify(page.items.find((i) => i.kind === "watchlist")));
  check("...other shelves and custom lists never reach the row", rowEv.filter((e) => e.kind === "watchlist").flatMap((e) => e.subjects.map((x) => x.tmdbId)).join() === "999");
  // A shared-watchlist space's entry (at.stim.tv.watchlistItem) is never an event: not on the row.
  h.f.onEvent({
    kind: "commit",
    commit: { did: A, seq: 0, timeUs: (T0 + 40 * MIN) * 1000, operation: "create", collection: "at.stim.tv.watchlistItem", rkey: "3lw1", cid: "bafyw", record: { $type: "at.stim.tv.watchlistItem", addedAt: iso(T0 + 39 * MIN), identifiers: { tmdbId: "4242" } } },
  });
  check("a space's watchlist entry never reaches the row", !h.f.rowEvents(V).some((e) => e.subjects.some((x) => x.tmdbId === 4242)));
  // A few adds by one person within a day (not a burst): one card, the newest first.
  for (const [i, id] of [[1, "21"], [2, "22"], [3, "23"]] as const) h.f.onEvent(li(`3ld${i}`, { identifiers: { tmdbId: id } }, "create", T0 + 40 * MIN + i * 5 * MIN));
  const rowEv2 = h.f.rowEvents(V);
  const adds = rowEv2.filter((e) => e.kind === "watchlist");
  check("one person's Watchlist adds within a day: one card of them all", adds.length === 1 && adds[0].subjects.map((x) => x.tmdbId).join() === "23,22,21,999", adds);
  check("...favorites still their own card", rowEv2.filter((e) => e.kind === "favorite").length === 1 && rowEv2.every((e) => e.subjects.every((x) => (e.kind === "favorite") === [11, 12, 13].includes(x.tmdbId))), rowEv2);
  // Glyphs from the index alone.
  emit(h, commit(A, rk(1), "create", { ...rec({ tmdbId: "13", episode: 1, note: "a note" }), rewatch: true }));
  const flags = h.store.itemFlags(A, [rk(1)], 13, [{ season: 1, episode: 1 }]);
  check("glyphs: note (presence only), rewatch, heart (show favorited) without fetching text", flags.note && flags.rewatch && flags.heart, flags);
  check("a show-level favorite is not an episode-level heart (an /activity card's)", flags.heartEpisode === false, flags);
  check("no heart for a show they haven't favorited", !h.store.itemFlags(A, [rk(1)], 77, [{ season: 1, episode: 1 }]).heart);
  // Catch-up: a page of favorites / list items, recent and not a burst.
  const h2 = harness({
    listRecent: async (_d, collection) => ({
      records:
        collection === "at.stim.tv.favorite"
          ? [{ rkey: "tv-5", value: { mediaType: "tv", tmdbId: "5", createdAt: iso(T0 - HOUR) } }, { rkey: "tv-6", value: { mediaType: "tv", tmdbId: "6", createdAt: iso(T0 - 10 * DAY) } }]
          : Array.from({ length: 8 }, (_, i) => ({ rkey: `3lx${i}`, value: { listType: "tv_show_watchlist", creativeWorkType: "tv_show", identifiers: { tmdbId: String(i + 1) }, addedAt: iso(T0 - HOUR + i * 1000) } })),
    }),
  });
  const W = did(8100);
  h2.store.networkAccountSeen(A, T0);
  tvFollow(h2, W, [A]);
  await h2.f.settle();
  const evs = h2.store.friendsEvents(W, 0, 100);
  check("catch-up keeps the recent favorite, drops the old one and the burst of list items", evs.length === 1 && evs[0].tmdbId === 5, evs.map((e) => e.tmdbId));
  // Retention: gone with tracking.
  h.store.applyDelete(V, "at.stim.tv.follow", A);
  h.f.syncTvlogFollows(V, true);
  h.f.prune();
  check("unfollowed: their events are dropped", h.store.friendsEvents(V, 0, 100).length === 0 && h.store.friendsEvents(did(8099), 0, 100).length === 0);
}

console.log("network follows (socket #2): edges touching a tvlog member, from accounts not indexed here");
{
  const h = harness();
  const M = did(7500); // a member (signed in here)
  const S = did(7501); // a stranger, never signed in here
  const X = did(7502); // another stranger
  h.store.upsertAccount({ did: M, handle: null, pds: null, routing: "public", diarySpace: null, watchlistSpace: null });
  const fcommit = (who: string, subject: string, op: "create" | "delete" = "create", rkey = subject): JetEvent => ({
    kind: "commit",
    commit: { did: who, seq: 0, timeUs: T0 * 1000, operation: op, collection: "at.stim.tv.follow", rkey, cid: "bafyf", record: op === "delete" ? null : { $type: "at.stim.tv.follow", subject, createdAt: iso(T0) } },
  });
  h.f.onEvent(fcommit(S, M));
  check("a stranger following a member is counted", h.store.tvFollowers(M, 10).some((f) => f.did === S));
  h.f.onEvent(fcommit(S, X));
  check("a follow between two non-members is not stored", !h.store.tvFollows(S, X));
  h.f.onEvent(fcommit(S, M, "create", X));
  check("a record whose key isn't its subject is refused", h.store.tvFollowers(X, 10).length === 0);
  h.f.onEvent(fcommit(M, S));
  check("an indexed account's follows are left to its own index (not taken from socket #2)", !h.store.tvFollows(M, S));
  h.f.onEvent(fcommit(S, M, "delete"));
  check("an unfollow on the feed removes the edge", !h.store.tvFollows(S, M));
}

console.log("migration v10 -> v20: Bluesky-derived rows wiped, tvlog follows kept");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friends-v11-"));
  const file = path.join(dir, "appview.sqlite");
  const s = openStore(file);
  s.close();
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const raw = new DatabaseSync(file);
  // Back to v10 as deployed: a viewer with a Bluesky list (via 1), a tvlog
  // follow (via 2), and one both (via 3); logs of all three.
  raw.exec("DROP INDEX list_items_by_position; ALTER TABLE list_items DROP COLUMN position; DROP TABLE favorites; CREATE TABLE favorites (did TEXT NOT NULL, rkey TEXT NOT NULL, tmdb_id INTEGER NOT NULL, season INTEGER, episode INTEGER, title TEXT, poster_url TEXT, created_at TEXT NOT NULL, created_ms INTEGER NOT NULL, PRIMARY KEY (did, rkey)) WITHOUT ROWID; CREATE INDEX favorites_by_time ON favorites (did, created_ms DESC); DROP TABLE bsky_follows; DROP TABLE suggest_prefs; DROP TABLE suggest_dismissed; ALTER TABLE network_logs DROP COLUMN note; ALTER TABLE network_logs DROP COLUMN rewatch; DROP TABLE network_events; DROP TABLE note_likes; DROP TABLE notifications; DROP TABLE notifications_seen; DROP TABLE note_replies; DROP TABLE show_meta; DROP TABLE show_genres; DROP TABLE genre_names; DROP TABLE ratings; ALTER TABLE accounts DROP COLUMN ratings_indexed_at; PRAGMA user_version = 10;");
  const V = did(1);
  const [Bs, Tv, Both] = [did(2), did(3), did(4)];
  raw.prepare("INSERT INTO follow_lists (viewer, fetched_at, follows, truncated) VALUES (?, ?, 2, 0)").run(V, T0);
  for (const [d, via] of [[Bs, 1], [Tv, 2], [Both, 3]] as const) {
    raw.prepare("INSERT INTO follows (viewer, did, via) VALUES (?, ?, ?)").run(V, d, via);
    raw.prepare("INSERT INTO network_logs (did, rkey, tmdb_id, season, episode, watched_ms, watched_precision, created_ms, indexed_at) VALUES (?, 'r1', 1, 1, 1, ?, NULL, ?, ?)").run(d, T0, T0, T0);
    raw.prepare("INSERT INTO network_accounts (did, first_seen_at, catchup_state) VALUES (?, ?, 'done')").run(d, T0);
  }
  raw.close();
  const m = openStore(file);
  const rowDids = new Set(m.friendsCandidates(V, 0, 100).map((l) => l.did));
  check("schema is v20", m.schemaVersion() === 20);
  check("the row is tvlog follows only at once (Tv, Both; not Bs)", rowDids.has(Tv) && rowDids.has(Both) && !rowDids.has(Bs) && rowDids.size === 2, [...rowDids]);
  check("stored Bluesky lists deleted; nobody opted in", m.followList(V) === null && m.networkCounts().followLists === 0 && m.bskySuggest(V) === null && m.blueskyFollowsOnTvlog(V, 100).length === 0);
  check("logs only a Bluesky list kept are dropped, that account back to idle", rowsOf(m, Bs) === 0 && m.networkCounts().rows === 2 && m.networkCatchupsDue(T0, 0, 5, 10).length === 0);
  m.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("schema: v4 migrates to the latest (v20)");
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friends-mig-"));
  const file = path.join(dir, "appview.sqlite");
  const s = openStore(file);
  s.setPrivateNote(did(1), "3m1", "p", 1);
  s.close();
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const raw = new DatabaseSync(file);
  raw.exec("DROP INDEX list_items_by_position; ALTER TABLE list_items DROP COLUMN position; DROP TABLE network_logs; DROP TABLE network_accounts; DROP TABLE follow_lists; DROP TABLE follows; DROP TABLE network_profiles; DROP TABLE favorites; DROP TABLE tv_follows; ALTER TABLE accounts DROP COLUMN favorites_indexed_at; ALTER TABLE accounts DROP COLUMN follows_indexed_at; ALTER TABLE accounts DROP COLUMN settings_indexed_at; DROP TABLE friend_notes; DROP TABLE friend_spaces; DROP TABLE bsky_follows; DROP TABLE suggest_prefs; DROP TABLE suggest_dismissed; DROP TABLE network_events; DROP TABLE note_likes; DROP TABLE notifications; DROP TABLE notifications_seen; DROP TABLE note_replies; DROP TABLE show_meta; DROP TABLE show_genres; DROP TABLE genre_names; DROP TABLE ratings; ALTER TABLE accounts DROP COLUMN ratings_indexed_at; PRAGMA user_version = 4;");
  raw.close();
  const m = openStore(file);
  check("v4 -> v20, existing data kept, new tables usable", m.schemaVersion() === 20 && m.privateNotes(did(1)).get("3m1") === "p" && m.networkCounts().rows === 0 && m.tvFollowTotal() === 0);
  m.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("the home row's event cards: favorites and Watchlist adds share the cap, newest first");
{
  const h = harness();
  const V = did(8100);
  const people = Array.from({ length: 12 }, (_, i) => did(8101 + i));
  tvFollow(h, V, people);
  await h.f.settle();
  const ev = (who: string, collection: string, rkey: string, at: number, record: Record<string, unknown>): JetEvent => ({
    kind: "commit",
    commit: { did: who, seq: 0, timeUs: at * 1000, operation: "create", collection, rkey, cid: "bafye", record },
  });
  people.forEach((p, i) => {
    const at = T0 + i * 2 * MIN;
    h.f.onEvent(ev(p, "at.stim.tv.favorite", `tv-${300 + i}`, at, { $type: "at.stim.tv.favorite", mediaType: "tv", tmdbId: String(300 + i), createdAt: iso(at) }));
    h.f.onEvent(ev(p, "at.stim.tv.listItem", `3lx${i}`, at + MIN, { $type: "at.stim.tv.listItem", creativeWorkType: "tv_show", listType: "tv_show_watchlist", addedAt: iso(at + MIN), identifiers: { tmdbId: String(400 + i) } }));
    h.f.onEvent(ev(p, "at.stim.tv.listItem", `3ly${i}`, at + MIN, { $type: "at.stim.tv.listItem", creativeWorkType: "tv_show", listType: "custom", listUri: `at://${p}/at.stim.tv.list/1`, addedAt: iso(at + MIN), identifiers: { tmdbId: String(500 + i) } }));
  });
  const row = h.f.rowEvents(V);
  check("24 event cards by 12 people: the cap holds", row.length === FRIENDS_MAX, row.length);
  check("...newest first, favorites and adds interleaved", row.every((x, i) => i === 0 || row[i - 1].createdMs >= x.createdMs) && row[0].kind === "watchlist" && row[1].kind === "favorite", row.map((e) => e.kind));
  check("...never a custom list's item", !row.some((e) => e.subjects.some((x) => x.tmdbId >= 500)));
  check("...no card holds both kinds", row.every((e) => e.subjects.every((x) => (e.kind === "favorite" ? x.tmdbId < 400 : x.tmdbId >= 400))));
}

console.log("the friends query: plan and timing (5,000 follows x 100k rows)");
{
  const s = openStore(":memory:");
  const N_ACCOUNTS = 10_000;
  const PER = 10; // 100k rows
  let t = performance.now();
  for (let a = 0; a < N_ACCOUNTS; a++) {
    const d = did(a + 1);
    const rowsA = [];
    for (let i = 0; i < PER; i++) {
      rowsA.push({ rkey: rk(a * PER + i), tmdbId: 1 + ((a * 7 + i) % 3000), season: 1, episode: i + 1, watchedMs: T0 - (a * PER + i) * 1000, watchedAtPrecision: null, createdMs: T0 - (a * PER + i) * 1000 });
    }
    s.networkCatchUp(d, rowsA as never, rowsA.map((r) => r.rkey), true, T0, PER_ACCOUNT_CAP);
  }
  const loadMs = performance.now() - t;
  const V = did(99_999);
  // Follows half of the accounts (every other one), so 50k candidate rows.
  const follows = Array.from({ length: 5000 }, (_, i) => did(i * 2 + 1));
  s.setTvlogRowFollows(V, follows);
  check("100k rows loaded", s.networkCounts().rows === N_ACCOUNTS * PER, s.networkCounts().rows);
  const plan = s.explain(
    `SELECT l.did, l.rkey, l.tmdb_id, l.season, l.episode, l.created_ms
     FROM follows f CROSS JOIN network_logs l ON l.did = f.did
     WHERE f.viewer = ? AND f.did != ? AND l.created_ms >= ?
     ORDER BY l.created_ms DESC, l.rkey DESC LIMIT ?`,
    V,
    V,
    T0 - RETENTION_MS,
    300,
  );
  check("plan: follows by primary key, then network_logs by (did, created_ms)", plan.some((p) => /follows USING PRIMARY KEY|follows USING COVERING INDEX sqlite_autoindex/.test(p) || /SEARCH f USING/.test(p)) && plan.some((p) => /network_logs_by_did_time|SEARCH l USING/.test(p)), plan);
  const times: number[] = [];
  let got = 0;
  for (let i = 0; i < 20; i++) {
    t = performance.now();
    got = s.friendsCandidates(V, T0 - RETENTION_MS, 300).length;
    times.push(performance.now() - t);
  }
  times.sort((a, b) => a - b);
  console.log(`       load ${Math.round(loadMs)} ms; query p50 ${times[10].toFixed(2)} ms, max ${times[19].toFixed(2)} ms (${got} candidates)`);
  check("candidates returned", got === 300);
  check("query p50 under 50 ms", times[10] < 50, times[10]);
  // A realistic one: 5,000 follows, of which 20 have logs.
  const s2 = openStore(":memory:");
  for (let a = 0; a < 20; a++) {
    const rowsA = Array.from({ length: 30 }, (_, i) => ({ rkey: rk(a * 30 + i), tmdbId: 1 + a, season: 1, episode: i + 1, watchedMs: T0 - i * HOUR, watchedAtPrecision: null, createdMs: T0 - i * HOUR - a }));
    s2.networkCatchUp(did(a * 250 + 1), rowsA as never, rowsA.map((r) => r.rkey), true, T0, PER_ACCOUNT_CAP);
  }
  s2.setTvlogRowFollows(V, Array.from({ length: 5000 }, (_, i) => did(i + 1)));
  const t2: number[] = [];
  for (let i = 0; i < 20; i++) {
    t = performance.now();
    s2.friendsCandidates(V, T0 - RETENTION_MS, 300);
    t2.push(performance.now() - t);
  }
  t2.sort((a, b) => a - b);
  console.log(`       realistic (5,000 follows, 20 with logs, 600 rows): p50 ${t2[10].toFixed(2)} ms`);
  check("realistic query p50 under 20 ms", t2[10] < 20, t2[10]);
}

console.log(failures ? `\n${failures} FAILED` : "\nall ok");
process.exit(failures ? 1 : 0);
