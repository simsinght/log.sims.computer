/**
 * The environment variables tvlog reads: each one's name, default and parsing,
 * in one place. docs/config.md documents every name read here (and the few
 * read elsewhere, below); scripts/config-docs-check.ts keeps the two in step
 * and fails on a process.env read outside the files allowed to make one.
 *
 * Accessors read process.env when called, so a value is read exactly when
 * its caller always read it: a module constant computed at import still is
 * (tiers/limits.ts, hosts.ts, readers.ts), a per-call check still is (the
 * TMDB key). Those that take `env` are called with a stand-in by the checks.
 *
 * Read elsewhere, on purpose:
 * - src/lib/sessionOptions.ts: SESSION_SECRET, NODE_ENV, NEXT_PHASE (the
 *   fail-closed secret rule, scripts/session-secret-check.ts).
 * - src/lib/debugRoutes.ts: TVLOG_DEBUG_ROUTES, ATP_TEST_HANDLE,
 *   ATP_TEST_APP_PASSWORD (the debug-route gate, scripts/debug-routes-check.ts).
 * - src/instrumentation.ts: NEXT_RUNTIME. Next drops the Node-only imports
 *   from the edge build only behind that exact `process.env` check.
 * - src/lib/offlineHeaders.ts and next.config.ts: TVLOG_BUILD_ID, inlined at
 *   build time.
 * - src/components/ServiceWorkerRegister.tsx: NODE_ENV, inlined into the
 *   client bundle.
 * - src/lib/env.ts: NODE_ENV (isProduction, re-exported below), the one
 *   accessor client code may import.
 *
 * Server code only: client modules import src/lib/env.ts instead (this
 * file's accessors name server secrets such as TMDB_API_KEY). One import
 * (./env.ts), erasable TS: the middleware and the strip-types checks can
 * load it.
 */
type Env = Record<string, string | undefined>;

function lower(raw: string | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

// --- generic parsers (src/lib/tiers/limits.ts) -----------------------------------

/** A whole number >= `min` (floored), else `fallback` (unset, blank, not a number, too small). */
export function envInt(name: string, fallback: number, min: number, env: Env = process.env): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : fallback;
}

/** The trimmed value, or `fallback` when unset or blank. */
export function envStr(name: string, fallback: string, env: Env = process.env): string {
  return env[name]?.trim() || fallback;
}

// --- set by Node / Next ---------------------------------------------------------

// NODE_ENV=production: defined in the client-safe src/lib/env.ts (a client
// module imports it from there, never from here).
export { isProduction } from "./env.ts";

// --- required in production -------------------------------------------------------

/** TMDB_API_KEY, or undefined (TMDB calls then answer 503). */
export function tmdbApiKey(): string | undefined {
  return process.env.TMDB_API_KEY;
}

/** TVLOG_HOSTS and BASE_URL as set (src/config/hosts.ts parses them). */
export function hostsEnv(): { hosts: string | undefined; baseUrl: string | undefined } {
  return { hosts: process.env.TVLOG_HOSTS, baseUrl: process.env.BASE_URL };
}

/** TVLOG_DATA_DIR trimmed, or undefined when unset or blank (src/lib/durableStore.ts). */
export function dataDirEnv(): string | undefined {
  return process.env.TVLOG_DATA_DIR?.trim() || undefined;
}

// --- feature and ops switches -------------------------------------------------------

/** TVLOG_APPVIEW=off (or 0 / false): no appview at all. */
export function appviewOff(): boolean {
  const v = lower(process.env.TVLOG_APPVIEW);
  return v === "0" || v === "off" || v === "false";
}

/** TVLOG_FRIENDS=off (or 0 / false) turns the Friends row off. On by default. */
export function friendsEnabled(env: Env = process.env): boolean {
  const v = env.TVLOG_FRIENDS?.trim().toLowerCase();
  return !(v === "off" || v === "0" || v === "false");
}

/**
 * TVLOG_POPFEED=off: tvlog ignores Popfeed entirely (an operations
 * kill-switch for reading the account's Popfeed records where they live,
 * src/lib/sources). Nothing is ever copied either way.
 */
export function popfeedReadOff(): boolean {
  return lower(process.env.TVLOG_POPFEED) === "off";
}

/**
 * TVLOG_HIDDEN_DIDS: the operator's denylist of accounts whose Popfeed
 * notes and logs tvlog never shows (dropped at ingest, purged at start,
 * filtered at read). Comma- or space-separated DIDs; raw string here,
 * parsed by src/lib/sources/popfeedNotes.ts parseHiddenDids.
 */
export function hiddenDidsEnv(): string {
  return process.env.TVLOG_HIDDEN_DIDS ?? "";
}

/** Whether the permission-set consent is on (TVLOG_OAUTH_INCLUDE=on). */
export function includeEnabled(env: Env = process.env): boolean {
  return lower(env.TVLOG_OAUTH_INCLUDE) === "on";
}

/** TVLOG_TMDB_CACHE=off: the TMDB cache stays in memory (no disk tier). */
export function tmdbDiskCacheOff(): boolean {
  return process.env.TVLOG_TMDB_CACHE === "off";
}

/**
 * TVLOG_LINK_PREVIEWS=off: no per-page link previews. Signed-out requests
 * for shareable pages redirect to /login as before (generic card) and the
 * /og/ card routes answer with the static default card.
 */
export function linkPreviewsOff(env: Env = process.env): boolean {
  return lower(env.TVLOG_LINK_PREVIEWS) === "off";
}

/** TVLOG_METRICS=off stops the resource-metrics sampler. */
export function metricsOff(): boolean {
  return process.env.TVLOG_METRICS?.trim().toLowerCase() === "off";
}

/** TVLOG_METRICS_INTERVAL_S in ms (seconds >= 1, rounded), else `fallbackMs`. */
export function metricsIntervalMs(fallbackMs: number): number {
  const raw = Number(process.env.TVLOG_METRICS_INTERVAL_S);
  return Number.isFinite(raw) && raw >= 1 ? Math.round(raw * 1000) : fallbackMs;
}

/** TVLOG_METRICS_TOKEN: the bearer token for /api/metrics, or undefined. */
export function metricsToken(): string | undefined {
  return process.env.TVLOG_METRICS_TOKEN;
}

/** SPACES_PDS_HOSTS split on commas, as set (src/lib/atproto/spaces-hosts.ts normalises). */
export function extraSpacesHosts(): string[] {
  return (process.env.SPACES_PDS_HOSTS ?? "").split(",");
}

// --- upstreams and debugging ---------------------------------------------------------

/** TMDB_API_BASE_URL trimmed, or undefined (the real API). */
export function tmdbApiBaseOverride(): string | undefined {
  return process.env.TMDB_API_BASE_URL?.trim() || undefined;
}

/** TMDB_LOG_REQUESTS=1 logs every outbound TMDB call (path only). */
export function tmdbLogRequests(): boolean {
  return process.env.TMDB_LOG_REQUESTS === "1";
}

/** TVLOG_JETSTREAM_HOSTS as a list, or undefined for the built-in hosts. */
export function jetstreamHosts(): string[] | undefined {
  return process.env.TVLOG_JETSTREAM_HOSTS?.split(",").map((h) => h.trim()).filter(Boolean);
}

/** TVLOG_RELAY_URL, default https://bsky.network. */
export function relayUrl(): string {
  return process.env.TVLOG_RELAY_URL?.trim() || "https://bsky.network";
}

/** TVLOG_READER_LOG=1 logs which path (index or PDS) answered each read. */
export function readerLog(): boolean {
  return process.env.TVLOG_READER_LOG === "1";
}

/**
 * Which build is running: the commit it was built from (short SHA; the
 * GIT_SHA build arg or git at build time, see next.config.ts) and its build
 * id. Both are inlined at build time (literal process.env reads); reported
 * by /api/healthz.
 */
export function buildInfo(): { commit: string; id: string } {
  return {
    commit: process.env.TVLOG_COMMIT || "unknown",
    id: process.env.TVLOG_BUILD_ID || "unknown",
  };
}
