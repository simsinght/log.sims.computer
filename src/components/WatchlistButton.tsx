"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { ShowListState } from "@/lib/atproto/records";

export default function WatchlistButton({
  tmdbId,
  title,
  initialState,
  extra = null,
}: {
  tmdbId: number;
  title: string;
  initialState: ShowListState;
  // Drawn on the control's line, right after it (the show's heart).
  extra?: ReactNode;
}) {
  const router = useRouter();
  const [state, setState] = useState<ShowListState>(initialState);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A fully watched show isn't a watchlist candidate: say so, plainly.
  if (state === "watched") {
    return (
      <div className="flex items-center gap-5">
        <p className="text-sm text-gray-400">Watched</p>
        {extra}
      </div>
    );
  }

  async function add() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/watchlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tmdbId, title }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? "Failed to add");
      }
      // A show in progress moves onto the watchlist with its episodes.
      const body = (await res.json().catch(() => ({}))) as { state?: ShowListState };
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
      const res = await fetch(`/api/watchlist?tmdbId=${tmdbId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error ?? "Failed to remove");
      }
      // With watched episodes it goes back to Currently Watching, not away.
      const body = (await res.json().catch(() => ({}))) as { state?: ShowListState };
      setState(body.state ?? "none");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to remove");
    } finally {
      setBusy(false);
    }
  }

  const onWatchlist = state === "watchlist";

  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      <button
        onClick={onWatchlist ? remove : add}
        disabled={busy}
        aria-label={onWatchlist ? "Remove from watchlist" : "Add to watchlist"}
        className={
          onWatchlist
            ? "inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-1.5 text-sm font-semibold text-black transition-colors hover:bg-gray-200 disabled:opacity-50"
            : "inline-flex items-center gap-1.5 rounded-full border border-gray-700 px-4 py-1.5 text-sm font-semibold text-gray-200 transition-colors hover:border-gray-500 hover:text-white disabled:opacity-50"
        }
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-3.5 w-3.5"
          aria-hidden="true"
        >
          {onWatchlist ? <path d="M20 6 9 17l-5-5" /> : <path d="M12 5v14M5 12h14" />}
        </svg>
        {onWatchlist ? "On Watchlist" : "Add to Watchlist"}
      </button>
      {extra}
      {state === "watching" && <span className="text-sm text-gray-400">Watching</span>}
      {error && <span className="text-xs text-red-300">{error}</span>}
    </div>
  );
}
