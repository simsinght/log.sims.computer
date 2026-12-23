/**
 * What client code may know about the environment: only build-time facts
 * Next inlines into the bundle (literal `process.env.NODE_ENV`). Nothing here
 * reads a server variable, so a "use client" module imports this, never
 * src/lib/config.ts (which holds the server's accessors: the TMDB key, the
 * metrics token, …). config.ts re-exports isProduction for server callers.
 *
 * No imports, erasable TS: the middleware and the strip-types checks load it.
 */

/** NODE_ENV=production (next build, next start, the container): secure cookies. */
export function isProduction(): boolean {
  // The literal process.env.NODE_ENV, which Next inlines at build time.
  return process.env.NODE_ENV === "production";
}
