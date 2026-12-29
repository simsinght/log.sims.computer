"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

// Asks for the pick at most this many times (each held up to 12s by the server).
const SETTLE_ASKS = 3;

/**
 * Drawn by a show or season page that rendered before its backdrop pick
 * was ready (src/lib/showBackdrop.ts: the default for now). It asks once
 * for the pick (GET /api/backdrop, which waits up to 12s for the measuring
 * under way; again, at most SETTLE_ASKS in all, while it isn't ready) and,
 * if it differs from what was drawn, refreshes the page in place
 * (router.refresh: the client cache and the service worker's saved payload
 * get the settled render, so the default doesn't stick). At most
 * SETTLE_ASKS requests per such render; nothing at all once the pick is
 * stored.
 */
export default function BackdropSettle({ tmdbId, season, shown }: { tmdbId: number; season?: number; shown: string | null }) {
  const router = useRouter();
  useEffect(() => {
    const ctrl = new AbortController();
    const q = new URLSearchParams({ tmdbId: String(tmdbId) });
    if (season !== undefined) q.set("season", String(season));
    // Each ask waits up to 12s on the server (the measuring may be queued
    // behind others); not ready: ask again, at most SETTLE_ASKS times.
    void (async () => {
      for (let i = 0; i < SETTLE_ASKS; i++) {
        try {
          const res = await fetch(`/api/backdrop?${q}`, { signal: ctrl.signal });
          if (!res.ok) return;
          const body = (await res.json()) as { path: string | null; settled: boolean };
          if (!body.settled) continue;
          if (body.path !== shown) router.refresh();
          return;
        } catch {
          // Gone (left the page) or offline: the next view picks it up.
          return;
        }
      }
    })();
    return () => ctrl.abort();
  }, [tmdbId, season, shown, router]);
  return null;
}
