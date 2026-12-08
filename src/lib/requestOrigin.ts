import { headers } from "next/headers";
import { originForHeaders } from "@/config/hosts";

/**
 * The configured origin (TVLOG_HOSTS) the current request arrived on; the
 * primary for an unknown host. Request-scoped (reads next/headers), so only
 * in route handlers and server components. See @/config/hosts.
 */
export async function requestOrigin(): Promise<string> {
  return originForHeaders(await headers());
}

/** An absolute URL for `path` on the current request's configured origin. */
export async function absoluteUrl(path: string): Promise<URL> {
  return new URL(path, await requestOrigin());
}
