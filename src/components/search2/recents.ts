"use client";

import { useSyncExternalStore } from "react";
import {
  addRecent,
  parseRecents,
  recentKey,
  removeRecent,
  serializeRecents,
  type RecentEntry,
} from "@/lib/searchRecents";

/**
 * Search's Recent list on this device (src/lib/searchRecents.ts for what is
 * kept): one localStorage key, read synchronously so the list is there the
 * moment search opens. Nothing leaves the device and nothing is synced, so
 * another phone or browser has its own list. Storage refused or full
 * (private mode): the list lives for this page only, or stays empty.
 */
const KEY = "tvlog.search.recent.v1";

const EMPTY: RecentEntry[] = [];
let snapshot: RecentEntry[] | null = null;
const listeners = new Set<() => void>();

function read(): RecentEntry[] {
  if (snapshot) return snapshot;
  try {
    snapshot = parseRecents(window.localStorage.getItem(KEY));
  } catch {
    snapshot = EMPTY;
  }
  return snapshot;
}

function write(next: RecentEntry[]) {
  snapshot = next;
  try {
    if (next.length) window.localStorage.setItem(KEY, serializeRecents(next));
    else window.localStorage.removeItem(KEY);
  } catch {
    // Not kept past this page.
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  // Another tab changed it.
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY || e.key === null) {
      snapshot = null;
      l();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", onStorage);
  };
}

export function useRecents(): RecentEntry[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

export function rememberRecent(entry: Omit<RecentEntry, "at">) {
  write(addRecent(read(), { ...entry, at: Date.now() }));
}

export function forgetRecent(entry: RecentEntry) {
  write(removeRecent(read(), recentKey(entry)));
}

export function clearRecents() {
  write([]);
}
