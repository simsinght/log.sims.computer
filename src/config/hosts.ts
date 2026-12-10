/**
 * The public origins this one instance answers on (TVLOG_HOSTS), and how a
 * request's host is matched against them.
 *
 * TVLOG_HOSTS is a comma-separated list of origins or bare hostnames; the
 * first is the primary. A bare hostname means https (http for localhost).
 * Unset, it falls back to BASE_URL (the old single-origin setting), then
 * http://localhost:3000, so behaviour is unchanged until it is set.
 *
 * The Host / X-Forwarded-Host headers are never trusted as such: a request's
 * host only selects one of the configured origins, and anything that matches
 * none of them (a spoofed or unknown Host, a bare IP) gets the primary. So no
 * client_id, redirect URI or absolute link is ever built from a header value.
 *
 * Kept free of `@/` aliases (its one import, ../lib/config.ts, has none of
 * its own) so plain node scripts (scripts/hosts-check.ts) and the middleware
 * can use it directly.
 */
import { hostsEnv } from "../lib/config.ts";

const FALLBACK_ORIGIN = "http://localhost:3000";

function isLocalName(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]"
  );
}

/**
 * One configured entry → its canonical origin (scheme://host[:port], lower
 * case, no default port, no path), or null if it isn't a usable http(s) URL.
 */
export function normalizeOrigin(entry: string): string | null {
  let value = entry.trim();
  if (!value) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    const hostname = value.split(/[/:]/)[0].toLowerCase();
    value = `${isLocalName(hostname) ? "http" : "https"}://${value}`;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname) return null;
  const hostname = url.hostname.replace(/\.$/, "");
  return `${url.protocol}//${hostname}${url.port ? `:${url.port}` : ""}`;
}

/**
 * Parse a TVLOG_HOSTS-style value into canonical origins, primary first,
 * de-duplicated. Falls back to `fallback` (BASE_URL) when nothing usable is
 * listed.
 */
export function parseHosts(
  value: string | undefined,
  fallback: string | undefined = undefined,
): string[] {
  const out: string[] = [];
  for (const part of (value ?? "").split(",")) {
    const origin = normalizeOrigin(part);
    if (origin && !out.includes(origin)) out.push(origin);
  }
  if (out.length) return out;
  return [normalizeOrigin(fallback ?? "") ?? FALLBACK_ORIGIN];
}

/** The host[:port] a canonical origin is reached at, as a Host header says it. */
function hostOf(origin: string): string {
  return new URL(origin).host;
}

/**
 * A Host / X-Forwarded-Host value → lower-case host[:port] with a trailing dot
 * and the scheme's default port dropped. Only the first of a comma-separated
 * forwarded list counts (the client-facing hop). Null when it isn't a plain
 * host[:port].
 */
export function normalizeHostHeader(
  value: string | null | undefined,
  scheme: "http:" | "https:",
): string | null {
  if (!value) return null;
  const first = value.split(",")[0].trim().toLowerCase();
  if (!first || /[\s/@?#\\]/.test(first)) return null;
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+?)\.?(?::(\d{1,5}))?$/.exec(first);
  if (!m) return null;
  const [, hostname, port] = m;
  const defaultPort = scheme === "https:" ? "443" : "80";
  return port && port !== defaultPort ? `${hostname}:${port}` : hostname;
}

/**
 * Which configured origin a request was made to: X-Forwarded-Host first (set
 * by the reverse proxy), then Host, each matched against the allowlist; the
 * primary (`origins[0]`) for anything else.
 */
export function resolveOrigin(
  origins: readonly string[],
  forwardedHost: string | null | undefined,
  host: string | null | undefined,
): string {
  for (const candidate of [forwardedHost, host]) {
    for (const origin of origins) {
      const scheme = new URL(origin).protocol as "http:" | "https:";
      if (normalizeHostHeader(candidate, scheme) === hostOf(origin)) return origin;
    }
  }
  return origins[0];
}

/** Whether `origin` is one of the configured origins (exact, canonical). */
export function isConfiguredOrigin(origins: readonly string[], origin: string): boolean {
  return origins.includes(origin);
}

// The process's configuration, read once from the environment.
const HOSTS_ENV = hostsEnv();
export const APP_ORIGINS: readonly string[] = Object.freeze(parseHosts(HOSTS_ENV.hosts, HOSTS_ENV.baseUrl));

/**
 * The primary origin: what stored sessions and OAuth states that predate
 * TVLOG_HOSTS were issued under, and what a request with an unknown host is
 * answered as. Also the one canonical origin for anything that must not vary
 * by host.
 */
export const PRIMARY_ORIGIN: string = APP_ORIGINS[0];

/** The configured origin for a request's headers (see resolveOrigin). */
export function originForHeaders(headers: {
  get(name: string): string | null;
}): string {
  return resolveOrigin(APP_ORIGINS, headers.get("x-forwarded-host"), headers.get("host"));
}
