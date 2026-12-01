/**
 * Next.js server-start hook. Runs once per server process, before any request.
 * Starts the appview (src/lib/appview/service.ts) — store, Jetstream
 * subscription, reconcile timer — on the Node runtime only. It is a no-op
 * without TVLOG_DATA_DIR and never throws: the app serves either way.
 */
export async function register(): Promise<void> {
  // The import must sit inside this exact check: Next compiles this file for
  // the edge runtime too and only drops the Node-only import (node:fs,
  // node:sqlite) when it is guarded like this.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { startAppview } = await import("@/lib/appview/service");
      startAppview();
    } catch (err) {
      console.error("[appview] failed to start", {
        name: err instanceof Error ? err.name : typeof err,
      });
    }
  }
}
