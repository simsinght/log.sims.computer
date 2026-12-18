/**
 * How old the home on screen is, for the home's refresh on return
 * (src/components/HomeFreshness.tsx). The service worker may open the home
 * from a saved copy (public/sw.js "The home opens from its saved copy"); it
 * marks that document with a `tvlog-early` Server-Timing entry carrying the
 * device time the copy was requested. Kept free of React so scripts can
 * check it (scripts/home-cache-check.ts).
 */

/** A home older than this is refreshed when the app comes back to the
 * foreground (and the worker refreshes an early copy older than this):
 * next.config.ts staleTimes, the age a page is reused in the app anyway. */
export const HOME_REFRESH_MS = 5 * 60 * 1000;

/**
 * Device time each render's data was current, keyed by the render's
 * `renderedAt` (server time, used only as an identity: the device clock may
 * differ). A render is current when first seen, except the first render of
 * an early-served document, which is as old as its saved copy.
 */
export function createHomeClock(now: () => number = Date.now) {
  const seen = new Map<number, number>();
  let documentClaimed = false;
  return {
    seenAt(renderedAt: number, earlySavedAt: number | null): number {
      let at = seen.get(renderedAt);
      if (at === undefined) {
        const t = now();
        at = !documentClaimed && earlySavedAt ? Math.min(earlySavedAt, t) : t;
        seen.set(renderedAt, at);
        if (seen.size > 20) seen.delete(seen.keys().next().value as number);
      }
      documentClaimed = true;
      return at;
    },
  };
}

/** Whether a home first current at `seenAt` should be refreshed now. */
export function homeIsStale(seenAt: number, nowMs: number): boolean {
  return nowMs - seenAt > HOME_REFRESH_MS;
}

/** The saved time of an early-served document (null: it came from the server). */
export function earlyDocumentSavedAt(): number | null {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as
      | (PerformanceNavigationTiming & { serverTiming?: PerformanceServerTiming[] })
      | undefined;
    const entry = nav?.serverTiming?.find((t) => t.name === "tvlog-early");
    const at = entry ? Number(entry.description) : NaN;
    return Number.isFinite(at) && at > 0 ? at : null;
  } catch {
    return null;
  }
}
