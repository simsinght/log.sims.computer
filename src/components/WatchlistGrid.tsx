"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { WatchlistShow } from "@/lib/atproto/records";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { SmallCheckIcon } from "@/components/ui/icons/SmallCheckIcon";
import { ToTopIcon } from "@/components/ui/icons/ToTopIcon";
import { showToast } from "@/components/Toaster";
import { GRID_POSTER_BOX, Poster } from "@/components/ui/Poster";
import { apiJson } from "@/lib/client/apiFetch";

function Card({
  show,
  canBump,
  onRemove,
}: {
  show: WatchlistShow;
  canBump: boolean;
  onRemove: (tmdbId: number) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [bumped, setBumped] = useState(show.bumped === true);
  const [bumping, setBumping] = useState(false);

  // "Bump next" (/api/next-up/bumped): into the home's Next up right after
  // the shows being watched (upcoming if nothing has aired); a second tap
  // undoes it.
  async function toggleBump() {
    const on = !bumped;
    setBumping(true);
    try {
      if (on) await apiJson("/api/next-up/bumped", { method: "POST", json: { tmdbId: show.tmdbId } }, "Couldn't bump it");
      else await apiJson(`/api/next-up/bumped?tmdbId=${show.tmdbId}`, { method: "DELETE" }, "Couldn't undo it");
      setBumped(on);
      showToast(on ? "Bumped into Next up" : "Bump undone");
      router.refresh();
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "Something went wrong", "warning");
    } finally {
      setBumping(false);
    }
  }

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await apiJson(`/api/watchlist?tmdbId=${show.tmdbId}`, { method: "DELETE" }, "Failed to remove");
    } catch (err) {
      // As the show page's watchlist button says it (WatchlistButton).
      setError(err instanceof Error ? err.message : "Failed to remove");
      setBusy(false);
      return;
    }
    // Drop cached pages (the show page's watchlist button) that predate it.
    router.refresh();
    onRemove(show.tmdbId);
  }

  return (
    <div className="group relative">
      <Link href={`/show/${show.tmdbId}`} prefetch={false} className="block">
        <Poster
          url={show.posterUrl}
          alt={show.title}
          sizes="(max-width: 640px) 33vw, (max-width: 1024px) 20vw, 160px"
          box={GRID_POSTER_BOX}
        />
        <div className="mt-2">
          <p className="truncate text-sm font-medium" title={show.title}>
            {show.title}
          </p>
          {show.year && <p className="text-xs text-gray-500">{show.year}</p>}
          {/* A watchlisted show partly seen already (an import found the
              plays): how far, so it reads as more than a plain wish. */}
          {show.watchedEpisodes > 0 && (
            <p className="truncate text-xs text-gray-500">
              {show.watchedEpisodes} {show.watchedEpisodes === 1 ? "episode" : "episodes"} seen
            </p>
          )}
        </div>
      </Link>
      {canBump && (
        <button
          type="button"
          onClick={toggleBump}
          disabled={bumping}
          aria-pressed={bumped}
          aria-label={bumped ? `${show.title} is bumped into Next up. Undo` : `Bump ${show.title} into Next up`}
          className={`-mb-1 -ml-1 mt-0.5 inline-flex min-h-7 items-center gap-1 rounded px-1 text-xs transition-colors disabled:opacity-50 ${
            bumped ? "font-medium text-gray-200" : "text-gray-500 hover:text-gray-300"
          }`}
        >
          {bumped ? <SmallCheckIcon className="h-3.5 w-3.5" strokeWidth={2.2} /> : <ToTopIcon className="h-3 w-3" />}
          {bumped ? "Next up" : "Bump next"}
        </button>
      )}
      {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
      <button
        onClick={remove}
        disabled={busy}
        aria-label={`Remove ${show.title} from watchlist`}
        className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-gray-200 backdrop-blur-sm transition-colors hover:bg-black hover:text-white disabled:opacity-50"
      >
        <CloseIcon className="h-4 w-4" />
      </button>
    </div>
  );
}

export default function WatchlistGrid({
  shows: initial,
  canBump = false,
}: {
  shows: WatchlistShow[];
  // "Bump next" under each show: the public watchlist only (a bump is a
  // field on the show's shelf item; a shared watchlist has none).
  canBump?: boolean;
}) {
  const [shows, setShows] = useState<WatchlistShow[]>(initial);

  function onRemove(tmdbId: number) {
    setShows((prev) => prev.filter((s) => s.tmdbId !== tmdbId));
  }

  if (shows.length === 0) {
    return (
      <div className="rounded-lg border-2 border-dashed border-gray-800 p-10 text-center">
        <p className="text-gray-400">Nothing on your watchlist yet.</p>
        <p className="mt-1 text-sm text-gray-500">
          Find a show and add it to keep track of what to watch next.
        </p>
        <Link
          href="/search"
          className="mt-5 inline-block rounded-full bg-white px-5 py-2 text-sm font-semibold text-black transition-colors hover:bg-gray-200"
        >
          Search shows
        </Link>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-3 gap-4 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6">
      {shows.map((show) => (
        <Card key={show.tmdbId} show={show} canBump={canBump} onRemove={onRemove} />
      ))}
    </div>
  );
}
