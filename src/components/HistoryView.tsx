"use client";

import { createContext, useContext, useEffect, useState } from "react";
import HistoryShows, { HistorySeasons } from "@/components/HistoryShows";

export type HistoryViewName = "episodes" | "seasons" | "shows";
const VIEW_KEY = "tvlog.historyView";

interface Ctx {
  // Null until mounted: the remembered choice lives in localStorage, so the
  // server (and the loading skeleton) never know it.
  view: HistoryViewName | null;
  setView: (v: HistoryViewName) => void;
}

const HistoryViewContext = createContext<Ctx>({ view: null, setView: () => {} });

export function useHistoryView(): Ctx {
  return useContext(HistoryViewContext);
}

/** Holds /history's Episodes/Seasons/Shows choice for the title row's switch and the list. */
export function HistoryViewProvider({ children }: { children: React.ReactNode }) {
  const [view, setViewState] = useState<HistoryViewName | null>(null);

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
    <HistoryViewContext.Provider value={{ view, setView }}>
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
          <HistorySeasons />
        </div>
      )}
      {(view === "shows" || opened.shows) && (
        <div hidden={view !== "shows"}>
          <HistoryShows />
        </div>
      )}
    </>
  );
}
