/**
 * The account's PDS write budget, so bulk jobs (the Trakt importer, the
 * lexicon-rename migration) never run it to zero and interactive logging
 * keeps working while they run.
 *
 * Bluesky's PDS limits repo writes per account (DID): 5,000 points per hour
 * and 35,000 per day, where a create costs 3 points, an update 2 and a delete
 * 1. An applyWrites batch costs the sum of its writes (batching saves
 * requests, not points). https://docs.bsky.app/docs/advanced-guides/rate-limits
 * Responses carry ratelimit-limit / -remaining / -reset (epoch seconds) /
 * -policy ("5000;w=3600") for whichever of the route's limiters has the
 * fewest points left, and a 429 RateLimitExceeded once one is spent. Other
 * PDS implementations may send different limits, or none.
 *
 * How the budget is tracked: src/lib/atproto/write.ts (every tvlog record
 * write goes through it) hands each write's cost and response headers to
 * observeWrite, per DID, in memory. The hourly / daily windows are taken from
 * ratelimit-policy (w=3600 / w=86400); between observations the estimate is
 * the last reported remaining minus what this process wrote since. A window
 * with no report yet is estimated from this process's own count. A 429
 * blocks bulk writes until its reset.
 *
 * Bulk writers call waitForBulkBudget before each write or batch: it waits
 * (sleeping, or the caller's own retry for the migration) while writing would
 * leave fewer than BULK_HOURLY_RESERVE / BULK_DAILY_RESERVE points. A server
 * that answers writes with no limit headers: on Bluesky's hosts
 * (*.host.bsky.network, bsky.social) the bulk pace is capped by this
 * process's own count at FALLBACK_HOURLY_POINTS / FALLBACK_DAILY_POINTS;
 * anywhere else it runs at the importer's normal pace.
 *
 * Interactive writes are never held back here: they spend the reserve. When
 * the server refuses one, write.ts throws RateLimitedError and the route
 * answers 429 with rateLimitMessage (src/lib/apiErrors.ts).
 *
 * Standalone-loadable (no imports, erasable TS only): the importer CLI and
 * scripts/rate-limit-check.ts load it under Node's type stripping, and client
 * components use the formatting helpers.
 */

export const POINTS = { create: 3, update: 2, delete: 1 } as const;

/** Bluesky's per-account repo write limits. */
export const HOURLY_LIMIT = 5000;
export const DAILY_LIMIT = 35000;

/**
 * Points a bulk job leaves untouched in each window for interactive use:
 * 1,000 an hour is about 200 logs (a log is a create plus a shelf update, 5-6
 * points); 3,000 a day about 600.
 */
export const BULK_HOURLY_RESERVE = 1000;
export const BULK_DAILY_RESERVE = 3000;

/**
 * Self-imposed bulk pace, counted by this process, for a Bluesky host that
 * sends no limit headers.
 */
export const FALLBACK_HOURLY_POINTS = 3500;
export const FALLBACK_DAILY_POINTS = 30000;

/**
 * Before anything is known about a Bluesky-hosted account (no write seen
 * since the process started; another process or app may have spent the
 * hour), a bulk job's first write is at most this many points; its response
 * headers then tell the truth.
 */
export const PROBE_POINTS = 30;

/** Bulk jobs keep this share of any other reported window (e.g. a per-IP one). */
export const OTHER_WINDOW_RESERVE_SHARE = 0.2;

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

// --- clock (fake in scripts/rate-limit-check.ts) -------------------------------

export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms))),
};

const G = globalThis as unknown as {
  __writeBudget?: { clock: Clock; accounts: Map<string, AccountBudget> };
};

/** Replace the clock (checks only). Returns the previous one. */
export function setClock(clock: Clock | null): Clock {
  const prev = state().clock;
  state().clock = clock ?? realClock;
  return prev;
}

export function now(): number {
  return state().clock.now();
}

export function sleep(ms: number): Promise<void> {
  return state().clock.sleep(ms);
}

// --- errors --------------------------------------------------------------------

/** The PDS refused a write for this account's rate limit. */
export class RateLimitedError extends Error {
  // Epoch ms when the server says the limit resets; null when it didn't say.
  resetAt: number | null;
  constructor(resetAt: number | null, options?: { cause?: unknown }) {
    super("RateLimitExceeded: the account's server is limiting writes", options);
    this.name = "RateLimitedError";
    this.resetAt = resetAt;
  }
}

export function isRateLimitedError(err: unknown): err is RateLimitedError {
  return err instanceof RateLimitedError || (err as { name?: unknown })?.name === "RateLimitedError";
}

type HeaderBag = Record<string, string | undefined> | undefined;

function header(h: HeaderBag, name: string): string | undefined {
  if (!h) return undefined;
  const v = h[name] ?? h[name.toLowerCase()];
  return typeof v === "string" ? v : undefined;
}

/**
 * When `err` is a PDS rate-limit refusal (429, error RateLimitExceeded, or a
 * message naming it), the reset time in epoch ms (null if not given);
 * undefined when it is some other error. Reads @atproto/xrpc's XRPCError:
 * `status`, `error` and the response `headers` (lower-cased).
 */
export function rateLimitResetAt(err: unknown): number | null | undefined {
  if (isRateLimitedError(err)) return err.resetAt;
  const e = err as { status?: unknown; error?: unknown; message?: unknown; headers?: HeaderBag } | null;
  if (!e || typeof e !== "object") return undefined;
  const limited =
    e.status === 429 ||
    e.error === "RateLimitExceeded" ||
    (typeof e.message === "string" && e.message.includes("RateLimitExceeded"));
  if (!limited) return undefined;
  return resetFromHeaders(e.headers);
}

function resetFromHeaders(h: HeaderBag): number | null {
  const reset = Number(header(h, "ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) {
    // Epoch seconds (the atproto servers); a small number is delta-seconds
    // (the IETF draft's form).
    return reset > 1e9 ? reset * 1000 : now() + reset * 1000;
  }
  const retryAfter = Number(header(h, "retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter >= 0) return now() + retryAfter * 1000;
  return null;
}

// --- per-account state ---------------------------------------------------------

interface WindowReport {
  limit: number;
  remaining: number;
  resetAt: number; // epoch ms
  seenAt: number;
  windowMs: number;
}

interface AccountBudget {
  host: string | null;
  // Bluesky's write windows as last reported.
  hour: WindowReport | null;
  day: WindowReport | null;
  // Any other reported window (keyed by its length), e.g. a per-IP limit.
  other: Map<number, WindowReport>;
  // A successful write came back without any ratelimit headers (and none since).
  headerless: boolean;
  // Something has been observed (a write, or a refusal) since the process began.
  observed: boolean;
  // This process's own writes, last 24 hours: [epoch ms, points].
  spent: Array<[number, number]>;
  // A 429 said: nothing more until then.
  blockedUntil: number | null;
}

function state() {
  return (G.__writeBudget ??= { clock: realClock, accounts: new Map() });
}

function account(did: string): AccountBudget {
  const m = state().accounts;
  let a = m.get(did);
  if (!a) {
    a = { host: null, hour: null, day: null, other: new Map(), headerless: false, observed: false, spent: [], blockedUntil: null };
    m.set(did, a);
  }
  return a;
}

/** Forget every account (checks only). */
export function resetBudgets(): void {
  state().accounts.clear();
}

/** Bluesky's own PDS hosts, where the documented limits apply. */
export function isBlueskyHost(host: string | null | undefined): boolean {
  if (!host) return false;
  const h = host.toLowerCase().replace(/:\d+$/, "");
  return h === "bsky.social" || h.endsWith(".bsky.social") || h.endsWith(".host.bsky.network");
}

function windowFromPolicy(policy: string | undefined, limit: number): number | null {
  const m = policy ? /w=(\d+)/.exec(policy) : null;
  if (m) return Number(m[1]) * 1000;
  // No policy: guess from Bluesky's numbers.
  if (limit === HOURLY_LIMIT) return HOUR_MS;
  if (limit === DAILY_LIMIT) return DAY_MS;
  return null;
}

function prune(a: AccountBudget, t: number): void {
  while (a.spent.length > 0 && a.spent[0][0] <= t - DAY_MS) a.spent.shift();
}

function spentSince(a: AccountBudget, since: number): number {
  let sum = 0;
  for (const [at, p] of a.spent) if (at > since) sum += p;
  return sum;
}

function report(a: AccountBudget, h: HeaderBag, t: number): boolean {
  const limit = Number(header(h, "ratelimit-limit"));
  const remaining = Number(header(h, "ratelimit-remaining"));
  if (!Number.isFinite(limit) || !Number.isFinite(remaining)) return false;
  const windowMs = windowFromPolicy(header(h, "ratelimit-policy"), limit);
  const resetAt = resetFromHeaders(h) ?? (windowMs ? t + windowMs : t + HOUR_MS);
  const r: WindowReport = { limit, remaining: Math.max(0, remaining), resetAt, seenAt: t, windowMs: windowMs ?? HOUR_MS };
  if (windowMs === HOUR_MS) a.hour = r;
  else if (windowMs === DAY_MS) a.day = r;
  else a.other.set(r.windowMs, r);
  return true;
}

/**
 * A write to `did`'s repo or space came back (success): its cost in points
 * and the response headers (lower-cased names, as @atproto/xrpc gives them).
 */
export function observeWrite(
  did: string,
  host: string | null,
  headers: HeaderBag,
  points: number,
): void {
  const a = account(did);
  const t = now();
  if (host) a.host = host;
  a.observed = true;
  // Recorded just before the report, so "spent since the report" excludes it.
  a.spent.push([t - 1, points]);
  prune(a, t);
  const any = !!header(headers, "ratelimit-limit");
  a.headerless = !any;
  if (any) report(a, headers, t);
  if (a.blockedUntil !== null && a.blockedUntil <= t) a.blockedUntil = null;
}

/** A write to `did` was refused for the rate limit. */
export function observeRateLimited(did: string, host: string | null, err: unknown): RateLimitedError {
  const a = account(did);
  const t = now();
  if (host) a.host = host;
  a.observed = true;
  const headers = (err as { headers?: HeaderBag })?.headers;
  if (headers) report(a, headers, t);
  const resetAt = rateLimitResetAt(err) ?? null;
  // Unknown reset: assume a minute, then let the next attempt tell.
  a.blockedUntil = resetAt ?? t + 60_000;
  // The refused window's report says 0 remaining; keep it so.
  const w = windowFromPolicy(header(headers, "ratelimit-policy"), Number(header(headers, "ratelimit-limit")));
  if (w === HOUR_MS && a.hour) a.hour.remaining = 0;
  if (w === DAY_MS && a.day) a.day.remaining = 0;
  return isRateLimitedError(err) ? err : new RateLimitedError(resetAt, { cause: err });
}

// --- the allowance -------------------------------------------------------------

export type WaitReason = "hour" | "day" | "server";

export interface Allowance {
  // Points a bulk job may write now without eating into the reserve
  // (Infinity: no limit known or applied).
  points: number;
  // When more becomes available (epoch ms), if `points` is short.
  until: number | null;
  reason: WaitReason | null;
}

function estimate(a: AccountBudget, r: WindowReport | null, limit: number, windowMs: number, t: number): { remaining: number; resetAt: number } {
  if (r && r.resetAt > t) {
    return { remaining: r.remaining - spentSince(a, r.seenAt), resetAt: r.resetAt };
  }
  // No report, or its window has reset: a fresh window less what this process
  // wrote since it began (bounded by one window back).
  const since = r ? Math.max(r.resetAt, t - windowMs) : t - windowMs;
  const lim = r ? r.limit : limit;
  // When the window resets next is unknown; the oldest counted write leaving
  // the window is the best guess.
  const first = a.spent.find(([at]) => at > since);
  return { remaining: lim - spentSince(a, since), resetAt: first ? first[0] + windowMs : t + windowMs };
}

/** What a bulk job may write for `did` right now. */
export function bulkAllowance(did: string, hostHint?: string | null): Allowance {
  const a = account(did);
  const t = now();
  prune(a, t);
  if (a.blockedUntil !== null) {
    if (a.blockedUntil > t) return { points: 0, until: a.blockedUntil, reason: "server" };
    a.blockedUntil = null;
  }
  const host = a.host ?? hostHint ?? null;
  const bluesky = isBlueskyHost(host);
  const sendsLimits = a.hour !== null || a.day !== null || a.other.size > 0;

  if (!a.observed && !sendsLimits) {
    // Nothing known yet. Bluesky: a small probe write first. Elsewhere: the
    // normal pace until the server says otherwise.
    return bluesky ? { points: PROBE_POINTS, until: null, reason: null } : { points: Infinity, until: null, reason: null };
  }

  if (a.headerless && !sendsLimits) {
    if (!bluesky) return { points: Infinity, until: null, reason: null };
    const hour = estimate(a, null, FALLBACK_HOURLY_POINTS, HOUR_MS, t);
    const day = estimate(a, null, FALLBACK_DAILY_POINTS, DAY_MS, t);
    return pick([
      { points: hour.remaining, until: hour.resetAt, reason: "hour" },
      { points: day.remaining, until: day.resetAt, reason: "day" },
    ]);
  }

  const candidates: Allowance[] = [];
  // A server that reports limits: Bluesky's windows (estimated from this
  // process's count when not reported), less the reserves.
  if (bluesky || a.hour) {
    const hour = estimate(a, a.hour, HOURLY_LIMIT, HOUR_MS, t);
    candidates.push({ points: hour.remaining - BULK_HOURLY_RESERVE, until: hour.resetAt, reason: "hour" });
  }
  if (bluesky || a.day) {
    const day = estimate(a, a.day, DAILY_LIMIT, DAY_MS, t);
    candidates.push({ points: day.remaining - BULK_DAILY_RESERVE, until: day.resetAt, reason: "day" });
  }
  for (const r of a.other.values()) {
    if (r.resetAt <= t) continue;
    // Other windows count requests, not points: never decremented locally,
    // only held back near their end.
    const keep = Math.ceil(r.limit * OTHER_WINDOW_RESERVE_SHARE);
    candidates.push({ points: r.remaining > keep ? Infinity : 0, until: r.resetAt, reason: "server" });
  }
  if (candidates.length === 0) return { points: Infinity, until: null, reason: null };
  return pick(candidates);
}

function pick(cs: Allowance[]): Allowance {
  let best = cs[0];
  for (const c of cs) if (c.points < best.points) best = c;
  return { points: Math.max(0, best.points), until: best.until, reason: best.reason };
}

export interface BulkWaitOptions {
  // Called once per wait with when it ends (epoch ms) and why.
  onWait?: (until: number, reason: WaitReason) => void;
  // Called when writing resumes after a wait.
  onResume?: () => void;
  host?: string | null;
}

/**
 * Waits until a bulk job may write at least `minPoints` for `did` (sleeping
 * out the hour or the day as needed), then returns how many points it may
 * write now (>= minPoints; Infinity when unlimited). The caller sizes its
 * next write or batch to fit.
 */
export async function waitForBulkBudget(
  did: string,
  minPoints: number,
  opts: BulkWaitOptions = {},
): Promise<number> {
  let waited = false;
  for (;;) {
    const a = bulkAllowance(did, opts.host);
    if (a.points >= minPoints) {
      if (waited) opts.onResume?.();
      return a.points;
    }
    const until = Math.max(a.until ?? now() + 60_000, now() + 1000);
    opts.onWait?.(until, a.reason ?? "server");
    waited = true;
    // A little past the reset, so the server's window has turned over.
    await sleep(until - now() + 2000);
  }
}

/** Whether `did`'s server has been seen reporting Bluesky-style write windows. */
export function reportsLimits(did: string): boolean {
  const a = G.__writeBudget?.accounts.get(did);
  return !!a && (a.hour !== null || a.day !== null);
}

/**
 * Interactive pre-check: throws RateLimitedError when this account is known
 * to be refused right now (a recent 429, or a reported window with fewer than
 * `points` left), so a multi-write action fails before writing anything
 * rather than halfway. Unknown state never throws.
 */
export function assertWriteBudget(did: string, points: number): void {
  const a = G.__writeBudget?.accounts.get(did);
  if (!a) return;
  const t = now();
  if (a.blockedUntil !== null && a.blockedUntil > t) throw new RateLimitedError(a.blockedUntil);
  for (const r of [a.hour, a.day]) {
    if (r && r.resetAt > t && r.remaining - spentSince(a, r.seenAt) < points) {
      throw new RateLimitedError(r.resetAt);
    }
  }
}

// --- import cost and duration --------------------------------------------------

export interface WriteCounts {
  creates: number;
  updates: number;
  deletes?: number;
}

export function pointsFor(c: WriteCounts): number {
  return c.creates * POINTS.create + c.updates * POINTS.update + (c.deletes ?? 0) * POINTS.delete;
}

export interface BulkRate {
  perHour: number;
  perDay: number;
}

/** What a bulk job gets per window on a Bluesky host that reports limits. */
export const BLUESKY_BULK_RATE: BulkRate = {
  perHour: HOURLY_LIMIT - BULK_HOURLY_RESERVE,
  perDay: DAILY_LIMIT - BULK_DAILY_RESERVE,
};

/**
 * How long a bulk job of `points` takes from a fresh budget, in ms: each
 * hourly window gives perHour, each daily window perDay; the writing itself
 * is taken as instant (seconds per window). 0 when it fits the first hour.
 */
export function bulkDurationMs(points: number, rate: BulkRate = BLUESKY_BULK_RATE): number {
  let t = 0;
  let left = points;
  let dayStart = 0;
  let dayUsed = 0;
  let guard = 0;
  while (left > 0 && guard++ < 100_000) {
    const take = Math.min(left, rate.perHour, rate.perDay - dayUsed);
    if (take <= 0) {
      t = dayStart + DAY_MS;
      dayStart = t;
      dayUsed = 0;
      continue;
    }
    left -= take;
    dayUsed += take;
    if (left > 0) {
      t += HOUR_MS;
      if (t - dayStart >= DAY_MS) {
        dayStart = t;
        dayUsed = 0;
      }
    }
  }
  return t;
}

/** "about 12 minutes", "about 3 hours", "about 2 days". */
export function aboutDuration(ms: number): string {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  if (min === 1) return "about a minute";
  if (min < 90) return `about ${min} minutes`;
  const hours = Math.round(min / 60);
  if (hours < 36) return `about ${hours} hours`;
  return `about ${Math.round(hours / 24)} days`;
}

/** The message an interactive write shows when the server refuses it. */
export function rateLimitMessage(resetAt: number | null, at: number = now()): string {
  const when = resetAt !== null && resetAt > at ? `in ${aboutDuration(resetAt - at)}` : "in a little while";
  return `Your account's server is limiting writes right now. Try again ${when}.`;
}

/** Seconds for a Retry-After header, or null when unknown. */
export function retryAfterSeconds(resetAt: number | null, at: number = now()): number | null {
  if (resetAt === null) return null;
  return Math.max(1, Math.ceil((resetAt - at) / 1000));
}

function fmt(n: number): string {
  return n.toLocaleString("en-US");
}

/**
 * The up-front estimate for an import: `plays` diary writes costing `points`
 * in all. `limited`: true for a server that limits writes (Bluesky's, or one
 * seen reporting limits), false for one known not to, null when unknown.
 */
export function importEstimateMessage(plays: number, points: number, limited: boolean | null, bluesky: boolean): string {
  const head = `About ${fmt(plays)} ${plays === 1 ? "play" : "plays"}.`;
  if (limited === null) return `${head} If your account's server limits writes, a large import pauses and resumes by itself.`;
  if (!limited) return `${head} This should take a few minutes.`;
  const ms = bulkDurationMs(points);
  if (ms === 0) return `${head} This should take a few minutes.`;
  const where = bluesky ? "On a Bluesky-hosted account" : "On your account's server";
  const span = aboutDuration(ms).replace(/^about /, "roughly ");
  return `${head} ${where} this takes ${span} because the server limits writes.`;
}
