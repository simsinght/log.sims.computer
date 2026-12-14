"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Whether a History bottom bar (HistoryControls: search field + Filters) is
 * on screen. AppChrome gives such a page /history's floating-corner
 * treatment (no Home button over the bar; the wordmark goes home), whatever
 * its path: /history, and someone else's history when it has the full
 * History page (/profile/<actor>/history for an account the index holds).
 * Their plain list has no bar, so it keeps the floating Home button.
 */
let mounted = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Called by the bar while it is mounted. */
export function useHistoryBarMounted(): void {
  useEffect(() => {
    mounted++;
    emit();
    return () => {
      mounted--;
      emit();
    };
  }, []);
}

/** True while some History bar is mounted. */
export function useHistoryBarShown(): boolean {
  return useSyncExternalStore(subscribe, () => mounted > 0, () => false);
}
