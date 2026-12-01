"use client";

import { createContext, useContext, useEffect, useState } from "react";
import HistoryShows from "@/components/HistoryShows";

export type HistoryViewName = "episodes" | "shows";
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

/** Holds /history's Episodes/Shows choice for the title row's switch and the list. */
export function HistoryViewProvider({ children }: { children: React.ReactNode }) {
  const [view, setViewState] = useState<HistoryViewName | null>(null);

  useEffect(() => {
    let v: HistoryViewName = "episodes";
    try {
      if (localStorage.getItem(VIEW_KEY) === "shows") v = "shows";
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
 * The two views. Episodes is the server-streamed first page (`episodes`), kept
 * mounted (hidden) while Shows is up so switching back is instant and keeps
 * what "Load more" added; Shows mounts the first time it's chosen and then
 * stays mounted for the same reason.
 */
export function HistoryPanels({ episodes }: { episodes: React.ReactNode }) {
  const { view } = useHistoryView();
  const [showsOpened, setShowsOpened] = useState(false);
  useEffect(() => {
    if (view === "shows") setShowsOpened(true);
  }, [view]);

  return (
    <>
      <div hidden={view === "shows"}>{episodes}</div>
      {(view === "shows" || showsOpened) && (
        <div hidden={view !== "shows"}>
          <HistoryShows />
        </div>
      )}
    </>
  );
}
