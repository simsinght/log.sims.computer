"use client";

import { useSyncExternalStore } from "react";
import { foldText } from "@/lib/searchText";

/**
 * Search history, on this device only (localStorage, one key). Two lists:
 *  - queries: what was typed when a result was opened from it (not every
 *    keystroke), newest first, at most MAX_QUERIES, folded duplicates merged;
 *  - viewed: shows opened from search, newest first, at most MAX_VIEWED,
 *    with the title, year and poster path needed to draw them offline.
 * Nothing leaves the device. "Clear" empties both; a query's × removes one.
 * Storage refused (private mode): history just stays empty.
 */
const KEY = "tvlog.search.history.v1";
const MAX_QUERIES = 8;
const MAX_VIEWED = 12;

export interface ViewedShow {
  tmdbId: number;
  title: string;
  year: string | null;
  posterPath: string | null;
  at: number;
}
export interface SearchHistory {
  queries: { q: string; at: number }[];
  viewed: ViewedShow[];
}

const EMPTY: SearchHistory = { queries: [], viewed: [] };
let snapshot: SearchHistory | null = null;
const listeners = new Set<() => void>();

function read(): SearchHistory {
  if (snapshot) return snapshot;
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<SearchHistory>) : null;
    snapshot = {
      queries: Array.isArray(parsed?.queries) ? parsed.queries.slice(0, MAX_QUERIES) : [],
      viewed: Array.isArray(parsed?.viewed) ? parsed.viewed.slice(0, MAX_VIEWED) : [],
    };
  } catch {
    snapshot = EMPTY;
  }
  return snapshot;
}

function write(next: SearchHistory) {
  snapshot = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage refused: keep it for this page only.
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) {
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

export function useSearchHistory(): SearchHistory {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

/** Opening a result: remember the query it came from and the show. */
export function rememberOpen(query: string, show: Omit<ViewedShow, "at">) {
  const h = read();
  const now = Date.now();
  const q = query.trim();
  const queries = q
    ? [{ q, at: now }, ...h.queries.filter((x) => foldText(x.q) !== foldText(q))].slice(0, MAX_QUERIES)
    : h.queries;
  const viewed = [{ ...show, at: now }, ...h.viewed.filter((v) => v.tmdbId !== show.tmdbId)].slice(0, MAX_VIEWED);
  write({ queries, viewed });
}

export function forgetQuery(q: string) {
  const h = read();
  write({ ...h, queries: h.queries.filter((x) => x.q !== q) });
}

export function clearSearchHistory() {
  write({ queries: [], viewed: [] });
}

/** Only if empty (the preview's first open): a few entries to look at. */
export function seedSearchHistory(seed: SearchHistory) {
  const h = read();
  if (h.queries.length || h.viewed.length) return;
  try {
    if (window.localStorage.getItem(`${KEY}.seeded`)) return;
    window.localStorage.setItem(`${KEY}.seeded`, "1");
  } catch {
    return;
  }
  write(seed);
}
