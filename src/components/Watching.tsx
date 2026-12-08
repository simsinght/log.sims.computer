"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import LogDialog, { LogTarget } from "@/components/LogDialog";
import EpisodeArt from "@/components/EpisodeArt";
import {
  WATCHING_GRID_CLASS,
  WATCHING_IMAGE_SIZES,
} from "@/components/watchingGrid";
import { episodeHref } from "@/lib/routes";
import { sectionHeading } from "@/components/ProfileRows";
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

// One quiet line under the Next up heading: the Discover row above is where
// to find something, and search is the floating button (header on desktop).
const EMPTY_COPY: Record<Empty, string> = {
  none: "Nothing in progress.",
  // Six months: WATCHING_STALE_DAYS (180) in lib/watchingRank.
  stale: "Nothing watched in the last six months.",
  caughtUp: "You're all caught up.",
};

function EmptyState({ kind, isNew }: { kind: Empty; isNew: boolean }) {
  // A brand-new account (nothing logged or shelved): what this space is for,
  // and the way in from Trakt.
  if (isNew) {
    return (
      <p className="text-sm text-gray-500">
        Episodes you log show up here.{" "}
        <Link
          href="/settings"
          className="text-gray-300 underline underline-offset-2 transition-colors hover:text-white"
        >
          Import from Trakt
        </Link>
      </p>
    );
  }
  return <p className="text-sm text-gray-500">{EMPTY_COPY[kind]}</p>;
}

export default function Watching({
  shows,
  inProgressCount,
  recentCount,
  isNew,
  discover,
}: {
  shows: WatchingShow[];
  inProgressCount: number;
  recentCount: number;
  // Nothing logged or shelved at all (a brand-new account).
  isNew: boolean;
  // The Discover row (server-rendered; null when there is nothing to show).
  discover?: ReactNode;
}) {
  const router = useRouter();
  const [logTarget, setLogTarget] = useState<LogTarget | null>(null);

  return (
    <div className="flex-1 bg-[#0a0a0a] text-[#ededed]">
      {/* Phones: room at the bottom so the last cards scroll clear of the
          floating profile + search buttons (AppChrome). */}
      <div className="container mx-auto max-w-3xl px-4 pb-36 pt-6 sm:pb-12">
        {discover}
        {/* FRIENDS ROW GOES HERE: directly under Discover, above Next up. */}
        <section
          aria-labelledby={discover ? "next-up-heading" : undefined}
          className={discover ? "mt-8" : undefined}
        >
          {/* Headed only under Discover, so the grid doesn't read as more of
              that row; on its own it is the page, as before. */}
          {discover && (
            <h2 id="next-up-heading" className={`mb-3 ${sectionHeading}`}>
              Next up
            </h2>
          )}
          {shows.length === 0 ? (
            <EmptyState
              isNew={isNew}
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
