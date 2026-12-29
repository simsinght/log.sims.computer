"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Drawn by a show or season page that rendered before its backdrop pick
 * was ready (src/lib/showBackdrop.ts: the default for now). It asks once
 * for the pick (GET /api/backdrop, which waits for the measuring under way)
 * and, if it differs from what was drawn, refreshes the page in place
 * (router.refresh: the client cache and the service worker's saved payload
 * get the settled render, so the default doesn't stick). No polling: one
 * request per such render; nothing at all once the pick is stored.
 */
export default function BackdropSettle({ tmdbId, season, shown }: { tmdbId: number; season?: number; shown: string | null }) {
  const router = useRouter();
  useEffect(() => {
    const ctrl = new AbortController();
    const q = new URLSearchParams({ tmdbId: String(tmdbId) });
    if (season !== undefined) q.set("season", String(season));
    fetch(`/api/backdrop?${q}`, { signal: ctrl.signal })
      .then((res) => (res.ok ? (res.json() as Promise<{ path: string | null; settled: boolean }>) : null))
      .then((body) => {
        if (body?.settled && body.path !== shown) router.refresh();
      })
      .catch(() => {
        // Gone (left the page) or offline: the next view picks it up.
      });
    return () => ctrl.abort();
  }, [tmdbId, season, shown, router]);
  return null;
}
