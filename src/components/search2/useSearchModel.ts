"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { showToast } from "@/components/Toaster";
import { apiJson } from "@/lib/client/apiFetch";
import { rememberRecent, useRecents } from "@/components/search2/recents";
import { mergeShows, type RowShow } from "@/components/search2/parts";
import { useShowSearch } from "@/components/search2/useShowSearch";
import type { MemberResult, OwnShow, PersonHit, SearchContext } from "@/components/search2/types";
import { matchesAllWords } from "@/lib/searchText";
import { handleAsName } from "@/lib/displayName";

/**
 * Everything the search page needs besides drawing: the typed text (seeded
 * from ?q= when the view is on /search, so Back lands on the same query),
 * the search, this device's Recent list, the viewer's shows by id, the
 * merged rows, and opening / bookmarking a result.
 *
 * `saveWatchlist` false: a bookmark tap changes only what this page shows
 * (the phone preview's read-only test account).
 */
export function useSearchModel({
  endpoint,
  contextUrl,
  onUrl,
  signedIn,
  saveWatchlist = true,
}: {
  endpoint: string;
  contextUrl: string;
  onUrl: boolean;
  signedIn: boolean;
  saveWatchlist?: boolean;
}) {
  const params = useSearchParams();
  const [input, setInput] = useState(() => (onUrl ? (params.get("q") ?? "") : ""));
  const search = useShowSearch(input, { endpoint, enabled: signedIn });
  const recents = useRecents();
  const context = useSearchContext(signedIn ? contextUrl : null);

  // The viewer's shows, with this page's own bookmark taps on top.
  const [overrides, setOverrides] = useState<Map<number, OwnShow | null>>(new Map());
  const mine = useMemo(() => {
    const m = new Map<number, OwnShow>((context?.mine ?? []).map((s) => [s.tmdbId, s]));
    overrides.forEach((v, k) => (v ? m.set(k, v) : m.delete(k)));
    return m;
  }, [context, overrides]);

  // Recent shows matching what is typed: on the first keystroke, no request.
  const local = useMemo<RowShow[]>(
    () =>
      search.folded
        ? recents
            .filter((r) => r.kind === "show" && matchesAllWords(r.name, input))
            .slice(0, 3)
            .map((r) => ({ tmdbId: Number(r.id), title: r.name, year: r.line, posterPath: r.image }))
        : [],
    [recents, input, search.folded],
  );
  const shows = search.answer?.shows ?? search.narrowed;
  const rows: RowShow[] = useMemo(() => mergeShows(local, shows), [local, shows]);

  const openShow = useCallback(
    (s: RowShow) => rememberRecent({ kind: "show", id: String(s.tmdbId), name: s.title, line: s.year, image: s.posterPath }),
    [],
  );
  const openPerson = useCallback(
    (p: PersonHit) =>
      rememberRecent({
        kind: "person",
        id: String(p.tmdbId),
        name: p.name,
        line: p.knownForTv.length ? p.knownForTv.join(", ") : p.department,
        image: p.profileUrl,
      }),
    [],
  );
  const openMember = useCallback(
    (m: MemberResult) =>
      rememberRecent({ kind: "member", id: m.handle, name: m.name || handleAsName(m.handle), line: `@${m.handle}`, image: m.avatar ?? null }),
    [],
  );

  const toggleWatchlist = useCallback(
    async (s: RowShow) => {
      const prev = mine.get(s.tmdbId) ?? null;
      const on = prev?.state === "watchlist";
      const set = (v: OwnShow | null) => setOverrides((m) => new Map(m).set(s.tmdbId, v));
      set(on ? null : { tmdbId: s.tmdbId, state: "watchlist", rating: null });
      if (!saveWatchlist) return;
      try {
        if (on) await apiJson(`/api/watchlist?tmdbId=${s.tmdbId}`, { method: "DELETE" }, "Couldn't remove it");
        else await apiJson("/api/watchlist", { method: "POST", json: { tmdbId: s.tmdbId, title: s.title } }, "Couldn't add it");
        showToast(on ? "Removed from your watchlist" : "Added to your watchlist");
      } catch (err) {
        set(prev);
        showToast(err instanceof Error && err.message ? err.message : "Something went wrong", "warning");
      }
    },
    [mine, saveWatchlist],
  );

  return { input, setInput, search, recents, mine, local, rows, openShow, openPerson, openMember, toggleWatchlist };
}

export type SearchModel = ReturnType<typeof useSearchModel>;

// The per-open context (the viewer's shows): one request per page load,
// kept in memory so reopening search or Back from a show draws at once.
let contextCache: { url: string; value: SearchContext } | null = null;

function useSearchContext(url: string | null): SearchContext | null {
  const [value, setValue] = useState<SearchContext | null>(() => (url && contextCache?.url === url ? contextCache.value : null));
  useEffect(() => {
    if (!url || value) return;
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then((r) => (r.ok ? (r.json() as Promise<SearchContext>) : { mine: [] }))
      .then((v) => {
        contextCache = { url, value: v };
        setValue(v);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [url, value]);
  return value;
}

// Signed in? One probe per page load (as the old SearchView did).
let sessionKnown: boolean | null = null;

export function useSignedIn(): boolean | null {
  const [signedIn, setSignedIn] = useState<boolean | null>(sessionKnown);
  useEffect(() => {
    if (sessionKnown !== null) return;
    fetch("/api/auth/session")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        sessionKnown = Boolean(data?.authenticated);
        setSignedIn(sessionKnown);
      })
      .catch(() => setSignedIn(false));
  }, []);
  return signedIn;
}
