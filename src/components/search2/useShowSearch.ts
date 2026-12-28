"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { foldText, matchesAllWords } from "@/lib/searchText";
import type { SearchAnswer, ShowHit } from "@/components/search2/types";

/**
 * Typing → one request per settled query, never one per keystroke:
 *  - a query already answered this session (Back, retyping, deleting a
 *    letter) is answered from memory at once: no request;
 *  - otherwise the request goes DELAY_MS after the last keystroke, and the
 *    one before it is aborted;
 *  - meanwhile `narrowed` is the last answer's shows that still match what
 *    is typed (when the new query extends it), so the list shrinks under the
 *    finger instead of blanking or flashing old results.
 * Nothing here touches the router: no server render per query.
 */
const DELAY_MS = 180;
const KEEP = 60;
const answers = new Map<string, SearchAnswer>();

export interface ShowSearchState {
  folded: string;
  /** The answer for exactly what is typed, or null while it is on its way. */
  answer: SearchAnswer | null;
  /** While waiting: the last answer's shows still matching the typing, or null (draw placeholders). */
  narrowed: ShowHit[] | null;
  pending: boolean;
  error: boolean;
  /** A guest out of lookups for the minute (429). */
  slowDown: boolean;
  /** The "People named …" row: search people for this query too (one request). */
  loadPeople: () => void;
}

export function useShowSearch(input: string, { endpoint, enabled = true }: { endpoint: string; enabled?: boolean }): ShowSearchState {
  const folded = foldText(input);
  const [, force] = useState(0);
  const [failure, setFailure] = useState<{ key: string; slow: boolean } | null>(null);
  const last = useRef<SearchAnswer | null>(null);
  const inflight = useRef<AbortController | null>(null);

  const key = folded;
  const answer = folded ? (answers.get(key) ?? null) : null;
  if (answer) last.current = answer;

  const run = useCallback(
    (q: string, k: string, people: boolean) => {
      inflight.current?.abort();
      const controller = new AbortController();
      inflight.current = controller;
      const params = new URLSearchParams({ q });
      if (people) params.set("people", "1");
      fetch(`${endpoint}?${params}`, { signal: controller.signal })
        .then((res) => {
          if (res.status === 429) throw new Error("slow");
          if (!res.ok) throw new Error(String(res.status));
          return res.json() as Promise<SearchAnswer>;
        })
        .then((a) => {
          answers.set(k, a);
          while (answers.size > KEEP) answers.delete(answers.keys().next().value as string);
          setFailure(null);
          force((n) => n + 1);
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          setFailure({ key: k, slow: err instanceof Error && err.message === "slow" });
        });
    },
    [endpoint],
  );

  useEffect(() => {
    if (!folded || !enabled || answers.has(key)) {
      inflight.current?.abort();
      return;
    }
    // Every keystroke restarts the wait (a space too, though "the " folds
    // to "the"): the request goes for what is typed once typing pauses.
    const q = input.trim();
    const id = setTimeout(() => run(q, key, false), DELAY_MS);
    return () => clearTimeout(id);
  }, [input, folded, key, run, enabled]);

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
  const failed = failure?.key === key ? failure : null;

  return {
    folded,
    answer,
    narrowed,
    pending: Boolean(folded) && enabled && !answer && !failed,
    error: Boolean(failed && !failed.slow),
    slowDown: Boolean(failed?.slow),
    loadPeople,
  };
}
