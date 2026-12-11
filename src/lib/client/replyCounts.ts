"use client";

import { useSyncExternalStore } from "react";

/**
 * Reply counts the note page has seen this visit (`author/rkey` → count),
 * laid over the counts note rows were rendered with: going back restores
 * a page from the router's cache, so a row would otherwise still show the
 * count from before a reply was posted or deleted. Memory only (this tab,
 * this visit); a fresh load of a page starts from the server's counts again.
 */
const counts = new Map<string, number>();
const listeners = new Set<() => void>();

function key(author: string, rkey: string): string {
  return `${author}/${rkey}`;
}

export function setReplyCount(author: string, rkey: string, n: number): void {
  if (counts.get(key(author, rkey)) === n) return;
  counts.set(key(author, rkey), n);
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** The note's reply count: the note page's latest when it has one, else the row's own. */
export function useReplyCount(author: string, rkey: string, rendered: number): number {
  const seen = useSyncExternalStore(
    subscribe,
    () => counts.get(key(author, rkey)),
    () => undefined,
  );
  return seen ?? rendered;
}
