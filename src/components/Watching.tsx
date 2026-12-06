"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import LogDialog, { LogTarget } from "@/components/LogDialog";
import EpisodeArt from "@/components/EpisodeArt";
import {
  WATCHING_GRID_CLASS,
  WATCHING_IMAGE_SIZES,
} from "@/components/watchingGrid";
import { episodeHref } from "@/lib/routes";
import type { WatchingShow } from "@/lib/watching";

function WatchingCard({
  show,
  onLog,
}: {
  show: WatchingShow;
  onLog: (target: LogTarget) => void;
}) {
  const label = `S${show.next.seasonNumber}E${show.next.episodeNumber}`;
  const episodeName =
    show.next.name.trim() || `Episode ${show.next.episodeNumber}`;
  // The whole card leads to the episode it is suggesting; the checkmark sits
  // over the art but outside the link, so it logs without navigating.
  const href = episodeHref(
    show.tmdbId,
    show.next.seasonNumber,
    show.next.episodeNumber,
  );
  return (
    <div className="flex flex-col overflow-hidden rounded-lg border border-gray-800 bg-[#141414]">
      <div className="relative">
        <Link
          href={href}
          prefetch={false}
          aria-label={`${show.title} ${label}`}
          className="block"
        >
          <EpisodeArt
            stillUrl={show.stillUrl}
            backdropUrl={show.backdropUrl}
            posterUrl={show.posterUrl}
            sizes={WATCHING_IMAGE_SIZES}
          />
        </Link>
        <button
          onClick={() =>
            onLog({
              tmdbId: show.tmdbId,
              mediaType: "tv",
              title: show.title,
              year: show.year,
              season: show.next.seasonNumber,
              episode: show.next.episodeNumber,
              episodeName: show.next.name,
              airDate: show.next.airDate,
              progress: {
                watched: show.watched,
                seasonEpisodeCounts: show.seasonEpisodeCounts,
              },
            })
          }
          aria-label={`Log ${label}`}
          className="absolute bottom-2 right-2 z-10 flex h-10 w-10 items-center justify-center rounded-full glass-on-image text-white transition-transform active:scale-95"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-5 w-5"
            aria-hidden="true"
          >
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </button>
      </div>
      <Link
        href={href}
        prefetch={false}
        className="group flex flex-1 flex-col gap-0.5 p-3"
      >
        <p className="truncate text-sm">
          <span className="font-medium transition-colors group-hover:text-white">
            {show.title}
          </span>
          <span className="text-gray-500"> · {label}</span>
        </p>
        <p className="truncate text-xs text-gray-300">{episodeName}</p>
      </Link>
    </div>
  );
}

// "none": nothing in progress at all; "stale": shows in progress, but none
// watched lately (see lib/watchingRank); "caughtUp": recent shows, all caught up.
type Empty = "none" | "stale" | "caughtUp";

const EMPTY_COPY: Record<Empty, [string, string]> = {
  none: [
    "Nothing in progress yet.",
    "Tap the search button to find a show and log your first episode.",
  ],
  stale: [
    "Nothing in progress lately.",
    // Six months: WATCHING_STALE_DAYS (180) in lib/watchingRank.
    "Shows you've watched in the last six months show up here.",
  ],
  caughtUp: [
    "You're all caught up.",
    "No new episodes to log right now. Search for something new to watch.",
  ],
};

function EmptyState({ kind }: { kind: Empty }) {
  const [title, body] = EMPTY_COPY[kind];
  return (
    <div className="rounded-lg border-2 border-dashed border-gray-800 p-10 text-center">
      <p className="text-gray-400">{title}</p>
      <p className="mt-1 text-sm text-gray-500">{body}</p>
      <Link
        href="/search"
        className="mt-5 inline-block rounded-full bg-white px-5 py-2 text-sm font-semibold text-black transition-colors hover:bg-gray-200"
      >
        Search shows
      </Link>
      {kind === "none" && (
        <p className="mt-4">
          <Link
            href="/settings"
            className="text-sm text-gray-400 underline-offset-2 transition-colors hover:text-white hover:underline"
          >
            Import your Trakt history
          </Link>
        </p>
      )}
    </div>
  );
}

export default function Watching({
  shows,
  inProgressCount,
  recentCount,
}: {
  shows: WatchingShow[];
  inProgressCount: number;
  recentCount: number;
}) {
  const router = useRouter();
  const [logTarget, setLogTarget] = useState<LogTarget | null>(null);

  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      {/* Phones: room at the bottom so the last cards scroll clear of the
          floating profile + search buttons (AppChrome). */}
      <div className="container mx-auto max-w-3xl px-4 pb-36 pt-6 sm:pb-12">
        <section>
          {shows.length === 0 ? (
            <EmptyState
              kind={
                inProgressCount === 0
                  ? "none"
                  : recentCount === 0
                    ? "stale"
                    : "caughtUp"
              }
            />
          ) : (
            <div className={WATCHING_GRID_CLASS}>
              {shows.map((show) => (
                <WatchingCard
                  key={show.tmdbId}
                  show={show}
                  onLog={setLogTarget}
                />
              ))}
            </div>
          )}
        </section>
      </div>

      {logTarget && (
        <LogDialog
          target={logTarget}
          onClose={() => setLogTarget(null)}
          onLogged={() => router.refresh()}
        />
      )}
    </div>
  );
}
