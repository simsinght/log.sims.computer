"use client";

import { useContext, useState } from "react";
import HistoryList, { HistorySkeleton } from "@/components/HistoryList";
import HistoryTitle from "@/components/HistoryTitle";
import HistoryControls from "@/components/HistoryControls";
import { HistoryPanels, HistoryViewProvider } from "@/components/HistoryView";
import { RestoreContext, peekRestore } from "@/lib/client/useHistorySnapshot";

/**
 * history/loading.tsx's content. Going back to /history after the router
 * dropped its copy of the page (every write calls router.refresh()), the page
 * is fetched again behind this: show /history as it was left (the snapshot,
 * src/lib/historySnapshot.ts) rather than a skeleton, so the swap to the real
 * page, restored from the same snapshot, changes nothing on screen. Anything
 * else (a fresh visit) gets `fallback`, the skeleton.
 */
export default function HistoryRestored({ fallback }: { fallback: React.ReactNode }) {
  const [restorable] = useState(() => peekRestore() !== null);
  if (!restorable) return fallback;
  return (
    <HistoryViewProvider>
      <HistoryTitle />
      <HistoryControls />
      {/* Restoring, the list takes its rows from the snapshot, not `initial`. */}
      <HistoryPanels episodes={<HistoryList initial={{ entries: [] }} />} />
    </HistoryViewProvider>
  );
}

/**
 * The Episodes list's Suspense fallback on the page (its first page streams
 * in after the rest): restoring, the rows as they were left, so the list
 * keeps its height (and the scroll its place) until the page lands;
 * otherwise the skeleton.
 */
export function EpisodesFallback() {
  const restore = useContext(RestoreContext);
  if (!restore?.lists.episodes) return <HistorySkeleton />;
  return <HistoryList initial={{ entries: [] }} />;
}
