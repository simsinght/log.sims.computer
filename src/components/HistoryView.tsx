"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import HistoryShows, { HistorySeasons } from "@/components/HistoryShows";
import { NO_FILTER, filterQuery, type HistoryFilter } from "@/lib/historyFilter";

export type HistoryViewName = "episodes" | "seasons" | "shows";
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
}

const HistoryViewContext = createContext<Ctx>({
  view: null,
  setView: () => {},
  filter: NO_FILTER,
  query: "",
  setFilter: () => {},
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
 */
export function HistoryViewProvider({
  children,
  initialFilter = NO_FILTER,
}: {
  children: React.ReactNode;
  initialFilter?: HistoryFilter;
}) {
  const [view, setViewState] = useState<HistoryViewName | null>(null);
  const [filter, setFilterState] = useState<HistoryFilter>(initialFilter);
  const query = filterQuery(filter);

  const setFilter = useCallback((f: HistoryFilter) => {
    setFilterState(f);
    const qs = filterQuery(f);
    try {
      window.history.replaceState(null, "", `${window.location.pathname}${qs ? `?${qs}` : ""}`);
    } catch {}
  }, []);

  useEffect(() => {
    let v: HistoryViewName = "episodes";
    try {
      const saved = localStorage.getItem(VIEW_KEY);
      if (saved === "shows" || saved === "seasons") v = saved;
    } catch {}
    setViewState(v);
  }, []);

  function setView(v: HistoryViewName) {
    setViewState(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {}
  }

  return (
    <HistoryViewContext.Provider value={{ view, setView, filter, query, setFilter }}>
      {children}
    </HistoryViewContext.Provider>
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
  const [opened, setOpened] = useState<{ seasons: boolean; shows: boolean }>({
    seasons: false,
    shows: false,
  });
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
