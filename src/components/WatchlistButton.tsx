"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ShowListState } from "@/lib/atproto/records";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { apiJson } from "@/lib/client/apiFetch";

/**
 * The watchlist toggle's state and requests, shared by the pill below and
 * the show page's list button (src/components/ShowListButton.tsx). `state`
 * "watched" means there is no watchlist action (a fully watched show).
 */
export function useWatchlist(tmdbId: number, title: string, initialState: ShowListState) {
  const router = useRouter();
  const [state, setState] = useState<ShowListState>(initialState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add() {
    setBusy(true);
    setError(null);
    try {
      const body = await apiJson<{ state: ShowListState }>(
        "/api/watchlist",
        { method: "POST", json: { tmdbId, title } },
        "Failed to add",
      );
      // A show in progress moves onto the watchlist with its episodes.
      setState(body.state ?? "watchlist");
      // Drop cached pages (this one, /watchlist, profile) that predate it.
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      const body = await apiJson<{ state: ShowListState }>(
        `/api/watchlist?tmdbId=${tmdbId}`,
        { method: "DELETE" },
        "Failed to remove",
      );
      // With watched episodes it goes back to Currently Watching, not away.
      setState(body.state ?? "none");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove");
    } finally {
      setBusy(false);
    }
  }

  const onWatchlist = state === "watchlist";
  return { state, onWatchlist, busy, error, toggle: onWatchlist ? remove : add };
}

export default function WatchlistButton({
  tmdbId,
  title,
  initialState,
  extra = null,
}: {
  tmdbId: number;
  title: string;
  initialState: ShowListState;
  // Drawn on the control's line, right after it (add to list). The show's
  // status ("Watching" / "Watched") is the page's, on the year line.
  extra?: ReactNode;
}) {
  const { state, onWatchlist, busy, error, toggle } = useWatchlist(tmdbId, title, initialState);

  // A fully watched show isn't a watchlist candidate: no button (the page
  // says "Watched" on the year line), just what goes beside it.
  if (state === "watched") {
    return extra ? <div className="flex items-center gap-5">{extra}</div> : null;
  }


  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <button
        onClick={toggle}
        disabled={busy}
        aria-label={onWatchlist ? "Remove from watchlist" : "Add to watchlist"}
        className={
          onWatchlist
            ? "inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-sm font-semibold text-black transition-colors hover:bg-gray-200 disabled:opacity-50"
            : "inline-flex items-center gap-1.5 rounded-full border border-gray-700 px-4 py-1.5 text-sm font-semibold text-gray-200 transition-colors hover:border-gray-500 hover:text-white disabled:opacity-50"
        }
      >
        <BookmarkIcon filled={onWatchlist} className="h-3.5 w-3.5" />
        {onWatchlist ? "On Watchlist" : "Watchlist"}
      </button>
      {extra}
      {error && <span className="text-xs text-red-300">{error}</span>}
    </div>
  );
}
