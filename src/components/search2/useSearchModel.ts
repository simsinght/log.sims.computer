"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { rememberOpen, useSearchHistory } from "@/components/search2/history";
import { localMatches, mergeShows, type RowShow } from "@/components/search2/parts";
import { useShowSearch } from "@/components/search2/useShowSearch";
import type { OwnShow, SearchContext } from "@/components/search2/types";

/**
 * What every direction shares: the typed text (seeded from ?q= so Back
 * lands on the same query), the search, this device's history, the
 * viewer's shows by id, the merged rows, and opening / bookmarking a row.
 *
 * `onWatchlist` is how a bookmark tap is saved; the preview passes nothing
 * and the tap only changes what this page shows (nothing is written).
 */
export function useSearchModel({
  endpoint,
  top = false,
  context,
}: {
  endpoint: string;
  top?: boolean;
  context: SearchContext | null;
}) {
  const params = useSearchParams();
  const [input, setInput] = useState(() => params.get("q") ?? "");
  const search = useShowSearch(input, { endpoint, top });
  const history = useSearchHistory();

  // The viewer's shows, with this page's own bookmark taps on top.
  const [overrides, setOverrides] = useState<Map<number, OwnShow | null>>(new Map());
  const mine = useMemo(() => {
    const m = new Map<number, OwnShow>((context?.mine ?? []).map((s) => [s.tmdbId, s]));
    overrides.forEach((v, k) => (v ? m.set(k, v) : m.delete(k)));
    return m;
  }, [context, overrides]);

  const local = useMemo(() => localMatches(input, [...mine.values()], history.viewed), [input, mine, history.viewed]);
  const shows = search.answer?.shows ?? search.narrowed;
  const rows: RowShow[] = useMemo(() => mergeShows(local, shows), [local, shows]);

  const open = useCallback(
    (s: RowShow) => rememberOpen(input, { tmdbId: s.tmdbId, title: s.title, year: s.year, posterPath: s.posterPath }),
    [input],
  );

  const toggleWatchlist = useCallback(
    (s: RowShow) => {
      setOverrides((prev) => {
        const next = new Map(prev);
        const on = mine.get(s.tmdbId)?.state === "watchlist";
        next.set(
          s.tmdbId,
          on ? null : { tmdbId: s.tmdbId, title: s.title, year: s.year, posterPath: s.posterPath, state: "watchlist", rating: null },
        );
        return next;
      });
    },
    [mine],
  );

  return { input, setInput, search, history, mine, local, rows, open, toggleWatchlist };
}

export type SearchModel = ReturnType<typeof useSearchModel>;

// The per-open context (the viewer's shows; trending for C): one request per
// page load, kept in memory so Back from a show draws at once.
let contextCache: { url: string; value: SearchContext } | null = null;

export function useSearchContext(url: string): SearchContext | null {
  const [value, setValue] = useState<SearchContext | null>(() => (contextCache?.url === url ? contextCache.value : null));
  useEffect(() => {
    if (value) return;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then((r) => (r.ok ? (r.json() as Promise<SearchContext>) : { mine: [], trending: [] }))
      .then((v) => {
        contextCache = { url, value: v };
        setValue(v);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [url, value]);
  return value;
}
