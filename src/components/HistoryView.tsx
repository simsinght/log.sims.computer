"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import HistoryShows, { HistorySeasons } from "@/components/HistoryShows";
import { NO_FILTER, filterQuery, parseHistoryFilter, type HistoryFilter } from "@/lib/historyFilter";
import {
  RestoreContext,
  SnapshotStoreContext,
  historySnapshotsFor,
  useKeepPage,
  useKeepScroll,
  useRestoreDecision,
} from "@/lib/client/useHistorySnapshot";

export type HistoryViewName = "episodes" | "seasons" | "shows";
const OWN_API = "/api/history";
const VIEW_KEY = "tvlog.historyView";

interface Ctx {
  // Null until mounted: the remembered choice lives in localStorage, so the
  // server (and the loading skeleton) never know it.
  view: HistoryViewName | null;
  setView: (v: HistoryViewName) => void;
  // The search and filters (src/lib/historyFilter.ts), and their canonical
  // query string ("" when none): what every view's requests carry.
  filter: HistoryFilter;
  query: string;
  setFilter: (f: HistoryFilter) => void;
  // Whose history: its API base ("/api/history", yours; someone else's is
  // "/api/profile/<did>/history", read-only and public only) and, for
  // someone else's, their DID (a row with their public note opens the note).
  api: string;
  noteAuthor: string | null;
}

const HistoryViewContext = createContext<Ctx>({
  view: null,
  setView: () => {},
  filter: NO_FILTER,
  query: "",
  setFilter: () => {},
  api: OWN_API,
  noteAuthor: null,
});

export function useHistoryView(): Ctx {
  return useContext(HistoryViewContext);
}

/**
 * Holds /history's Episodes/Seasons/Shows choice for the title row's switch
 * and the list, and the search and filters. The filters live in the URL
 * (`?q=&tag=&binge=`), so back and refresh keep them: the server reads them
 * for the first render (`initialFilter`), and a change here rewrites the URL
 * in place (history.replaceState: no navigation, no new history entry) while
 * each view fetches its own matching rows.
 *
 * Going back to /history restores it as it was left (src/lib/historySnapshot.ts):
 * `account` is the signed-in DID (the page passes it; the loading fallback,
 * which only ever restores, doesn't).
 *
 * Someone else's history (/profile/<actor>/history) is the same page with
 * `api` set to theirs and `noteAuthor` to their DID; it has no write
 * affordances to remove (History never had any).
 */
export function HistoryViewProvider({
  children,
  initialFilter = NO_FILTER,
  account,
  api = OWN_API,
  noteAuthor = null,
  startView,
}: {
  children: React.ReactNode;
  initialFilter?: HistoryFilter;
  account?: string | null;
  api?: string;
  noteAuthor?: string | null;
  // Opens on this view whatever was last chosen (someone's history with no
  // episode rows, only shows and seasons they rated or logged: Shows).
  startView?: HistoryViewName;
}) {
  // Where this history keeps its place: yours, or theirs (by API base).
  const [store] = useState(() => historySnapshotsFor(api === OWN_API ? null : api));
  const restore = useRestoreDecision(account, store);
  const [view, setViewState] = useState<HistoryViewName | null>(restore?.view ?? null);
  const [filter, setFilterState] = useState<HistoryFilter>(restore?.filter ?? initialFilter);
  const query = filterQuery(filter);
  useKeepPage({ view, filter }, [view, filter], store);
  useKeepScroll(restore, store);

  const setFilter = useCallback((f: HistoryFilter) => {
    setFilterState(f);
    const qs = filterQuery(f);
    try {
      window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    } catch {}
  }, []);

  useEffect(() => {
    if (restore) return;
    // The URL is the truth for the search/filters: a page payload the router
    // kept from before a search was typed (history.replaceState) has none.
    try {
      const fromUrl = parseHistoryFilter(new URLSearchParams(window.location.search));
      if (filterQuery(fromUrl) !== filterQuery(initialFilter)) setFilterState(fromUrl);
    } catch {}
    let v: HistoryViewName = "episodes";
    try {
      const saved = localStorage.getItem(VIEW_KEY);
      if (saved === "shows" || saved === "seasons") v = saved;
    } catch {}
    if (startView) v = startView;
    setViewState(v);
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function setView(v: HistoryViewName) {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {}
  }

  return (
    <SnapshotStoreContext.Provider value={store}>
    <RestoreContext.Provider value={restore}>
      <HistoryViewContext.Provider value={{ view, setView, filter, query, setFilter, api, noteAuthor }}>
        {children}
      </HistoryViewContext.Provider>
    </RestoreContext.Provider>
    </SnapshotStoreContext.Provider>
  );
}

/**
 * The three views. Episodes is the server-streamed first page (`episodes`),
 * kept mounted (hidden) while another view is up so switching back is
 * instant and keeps what "Load more" added; Seasons and Shows each mount the
 * first time they're chosen and then stay mounted for the same reason.
 */
export function HistoryPanels({ episodes }: { episodes: React.ReactNode }) {
  const { view } = useHistoryView();
  const restore = useContext(RestoreContext);
  const [opened, setOpened] = useState<{ seasons: boolean; shows: boolean }>(
    () => restore?.opened ?? { seasons: false, shows: false },
  );
  useKeepPage({ opened }, [opened]);
  useEffect(() => {
    if (view === "seasons" || view === "shows") {
      setOpened((o) => (o[view] ? o : { ...o, [view]: true }));
    }
  }, [view]);

  return (
    <>
      <div hidden={view === "seasons" || view === "shows"}>{episodes}</div>
      {(view === "seasons" || opened.seasons) && (
        <div hidden={view !== "seasons"}>
          <HistorySeasons active={view === "seasons"} />
        </div>
      )}
      {(view === "shows" || opened.shows) && (
        <div hidden={view !== "shows"}>
          <HistoryShows active={view === "shows"} />
        </div>
      )}
    </>
  );
}
