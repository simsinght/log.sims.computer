import { apiFetch } from "./apiFetch";

/**
 * Marks a request that only reads, though it is a POST: the service worker
 * (public/sw.js) leaves it alone, so it is not a write — no "You're offline —
 * not saved" answer or toast when it can't be sent (the caller just sees a
 * network error), and it doesn't count as this device's last write, which
 * keeps a saved home from opening early. The server ignores the header.
 */
export const DRY_RUN_HEADER = "X-Tvlog-Dry-Run";

/**
 * The catch-up route's dry run (POST /api/log/catch-up with `dryRun: true`):
 * what a catch-up would mark, without writing. Rejects on a network error,
 * as `fetch` does.
 */
export function catchUpDryRun(json: Record<string, unknown>): Promise<Response> {
  return apiFetch("/api/log/catch-up", {
    method: "POST",
    headers: { [DRY_RUN_HEADER]: "1" },
    json: { ...json, dryRun: true },
  });
}
