"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { foldText, matchesAllWords } from "@/lib/searchText";
import type { ShowHit, ShowSearchAnswer } from "@/components/search2/types";

/**
 * Typing → one request per settled query, never one per keystroke:
 *  - a query already answered this session (Back, retyping, deleting a
 *    letter) is answered from memory at once: no request;
 *  - otherwise the request goes DELAY_MS after the last keystroke, and the
 *    one before it is aborted;
 *  - meanwhile `shown` is the last answer narrowed to the titles that still
 *    match what is typed (when the new query extends it), so the list
 *    shrinks under the finger instead of blanking or flashing old results.
 * Nothing here touches the router: no server render per query.
 */
const DELAY_MS = 180;
const KEEP = 60;
const answers = new Map<string, ShowSearchAnswer>();

/** Counts for the preview's measurements (window.__searchStats). */
function stat(key: "requests" | "memoryHits") {
  const w = window as unknown as { __searchStats?: Record<string, number> };
  w.__searchStats ??= { requests: 0, memoryHits: 0 };
  w.__searchStats[key]++;
}

function keyFor(folded: string, top: boolean) {
  return `${top ? "t" : "-"}|${folded}`;
}

export function cachedAnswer(query: string, top: boolean): ShowSearchAnswer | null {
  return answers.get(keyFor(foldText(query), top)) ?? null;
}

export interface ShowSearchState {
  folded: string;
  /** The answer for exactly what is typed, or null while it is on its way. */
  answer: ShowSearchAnswer | null;
  /** While waiting: the last answer's shows still matching the typing, or null (draw placeholders). */
  narrowed: ShowHit[] | null;
  pending: boolean;
  error: boolean;
  /** The "People named …" row: search people for this query too (one request). */
  loadPeople: () => void;
}

export function useShowSearch(input: string, { endpoint, top = false }: { endpoint: string; top?: boolean }): ShowSearchState {
  const folded = foldText(input);
  const [, force] = useState(0);
  const [error, setError] = useState(false);
  const last = useRef<ShowSearchAnswer | null>(null);
  const inflight = useRef<AbortController | null>(null);

  const key = keyFor(folded, top);
  const answer = folded ? (answers.get(key) ?? null) : null;
  if (answer) last.current = answer;

  const run = useCallback(
    (q: string, k: string, people: boolean) => {
      inflight.current?.abort();
      const controller = new AbortController();
      inflight.current = controller;
      const params = new URLSearchParams({ q });
      if (top) params.set("top", "1");
      if (people) params.set("people", "1");
      stat("requests");
      fetch(`${endpoint}?${params}`, { signal: controller.signal })
        .then((res) => {
          if (!res.ok) throw new Error(String(res.status));
          return res.json() as Promise<ShowSearchAnswer>;
        })
        .then((a) => {
          answers.set(k, a);
          while (answers.size > KEEP) answers.delete(answers.keys().next().value as string);
          setError(false);
          force((n) => n + 1);
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          setError(true);
        });
    },
    [endpoint, top],
  );

  useEffect(() => {
    setError(false);
    if (!folded) {
      inflight.current?.abort();
      return;
    }
    if (answers.has(key)) {
      stat("memoryHits");
      inflight.current?.abort();
      return;
    }
    // Every keystroke restarts the wait (a space too, though "the " folds
    // to "the"): the request goes for what is typed once typing pauses.
    const q = input.trim();
    const id = setTimeout(() => run(q, key, false), DELAY_MS);
    return () => clearTimeout(id);
  }, [input, folded, key, run]);

  const loadPeople = useCallback(() => {
    if (folded) run(input.trim(), key, true);
  }, [folded, input, key, run]);

  let narrowed: ShowHit[] | null = null;
  if (folded && !answer && last.current) {
    const prev = foldText(last.current.query);
    if (prev && folded.startsWith(prev)) {
      narrowed = last.current.shows.filter(
        (s) => matchesAllWords(s.title, folded) || (s.originalTitle ? matchesAllWords(s.originalTitle, folded) : false),
      );
    }
  }

  return { folded, answer, narrowed, pending: Boolean(folded) && !answer && !error, error, loadPeople };
}
