"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFlipList } from "@/lib/client/flipList";
import { useRouter } from "next/navigation";
import Link from "next/link";
import LogDialog, { LogTarget } from "@/components/LogDialog";
import EpisodeArt from "@/components/EpisodeArt";
import {
  WATCHING_GRID_CLASS,
  WATCHING_IMAGE_SIZES,
} from "@/components/watchingGrid";
import { episodeHref, seasonHref } from "@/lib/routes";
import {
  POSTER_ROW_HEADING_GAP,
  POSTER_ROW_SECTION_GAP,
} from "@/components/PosterRow";
import { emptyKind, emptyLine, type EmptyPart } from "@/lib/homeEmpty";
import type { WatchingShow } from "@/lib/watching";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";
import { Page } from "@/components/ui/Page";
import { sectionHeading } from "@/components/ui/headings";
import { useNextUpHold } from "@/components/NextUpMenu";
import { showToast } from "@/components/Toaster";
import { apiJson } from "@/lib/client/apiFetch";
import { prefetchArt } from "@/lib/client/prefetchArt";
import NextUpTile, { type SeStyle, type TileVariant } from "@/components/NextUpTile";

function WatchingCard({
  show,
  onLog,
  onRemove,
  variant,
  se,
}: {
  show: WatchingShow;
  onLog: (target: LogTarget) => void;
  onRemove: () => void;
  variant: TileVariant;
  se?: SeStyle;
}) {
  // Press and hold (components/NextUpMenu): Go to show / season, Remove.
  const hold = useNextUpHold({
    tmdbId: show.tmdbId,
    seasonNumber: show.next.seasonNumber,
    title: show.title,
    onRemove,
  });
  const label = `S${show.next.seasonNumber}E${show.next.episodeNumber}`;
  // An upcoming card (not aired: a watchlist add or a bumped show waiting
  // on its episode) says "Upcoming · Jan 24" where the episode title goes,
  // has no log button (it can't be watched yet) and opens the season.
  const upcoming = show.upcoming;
  const episodeName = upcoming
    ? upcoming.label
    : show.next.name.trim() || `Episode ${show.next.episodeNumber}`;
  // The whole card leads to the episode it is suggesting; the checkmark sits
  // over the art but outside the link, so it logs without navigating.
  const href = upcoming
    ? seasonHref(show.tmdbId, show.next.seasonNumber)
    : episodeHref(show.tmdbId, show.next.seasonNumber, show.next.episodeNumber);
  const log = () =>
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
    });
  // For screen readers (swipe or browse to it); not a tab stop.
  const menuButton = (
    <button
      type="button"
      tabIndex={-1}
      aria-haspopup="menu"
      onClick={(e) => hold.openFromButton(e.currentTarget)}
      className="sr-only"
    >
      {`More for ${show.title}`}
    </button>
  );
  if (variant !== "now") {
    return (
      <NextUpTile
        show={show}
        variant={variant}
        href={href}
        label={label}
        episodeName={episodeName}
        upcoming={!!upcoming}
        se={se}
        onLog={log}
        cardProps={hold.cardProps}
        menuButton={menuButton}
        menu={hold.menu}
      />
    );
  }
  return (
    <div
      {...hold.cardProps}
      data-next-up-card
      data-flip-key={show.tmdbId}
      className="press-card flex select-none flex-col overflow-hidden rounded-lg border border-gray-800 bg-surface [-webkit-touch-callout:none] [-webkit-user-select:none]"
    >
      <div className="relative">
        <Link
          href={href}
          prefetch={false}
          draggable={false}
          aria-label={`${show.title} ${label}${upcoming ? `, ${upcoming.label}` : ""}`}
          className="block [-webkit-user-drag:none]"
        >
          <EpisodeArt
            stillUrl={show.stillUrl}
            backdropUrl={show.backdropUrl}
            posterUrl={show.posterUrl}
            sizes={WATCHING_IMAGE_SIZES}
          />
        </Link>
        {!upcoming && (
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
            className="absolute bottom-2 right-2 z-10 flex h-10 w-10 items-center justify-center rounded-full glass-on-image text-white press-grow"
          >
            <CheckIcon strokeWidth={2.5} className="h-5 w-5" />
          </button>
        )}
      </div>
      <Link
        href={href}
        prefetch={false}
        draggable={false}
        className="group flex flex-1 flex-col gap-0.5 p-3 [-webkit-user-drag:none]"
      >
        {/* The title gives way (ellipsis) so S#E# always shows in full. */}
        <p className="flex min-w-0 text-sm">
          <span className="truncate font-medium transition-colors group-hover:text-white">
            {show.title}
          </span>
          <span className="shrink-0 whitespace-pre text-gray-500">
            {" · "}
            {label}
          </span>
        </p>
        <p
          className={`truncate text-xs ${upcoming ? "text-gray-500" : "text-gray-300"}`}
        >
          {episodeName}
        </p>
      </Link>
      {/* For screen readers (swipe or browse to it); not a tab stop. */}
      <button
        type="button"
        tabIndex={-1}
        aria-haspopup="menu"
        onClick={(e) => hold.openFromButton(e.currentTarget)}
        className="sr-only"
      >
        {`More for ${show.title}`}
      </button>
      {hold.menu}
    </div>
  );
}

/** The Next up tiles' look ("now": the card before the redesign). */
export const NEXT_UP_TILES: TileVariant = "c";

const EMPTY_LINKS = { watchlist: "/watchlist", trakt: "/settings" } as const;

// One quiet line under the Next up heading (wording and rules in
// lib/homeEmpty): the Discover row above is where to find something, and
// search is the floating button (header on desktop).
function EmptyState({ parts }: { parts: EmptyPart[] }) {
  return (
    <p className="text-sm text-gray-500">
      {parts.map((p, i) =>
        "link" in p ? (
          <Link
            key={i}
            href={EMPTY_LINKS[p.link]}
            className="text-gray-300 underline underline-offset-2 transition-colors hover:text-white"
          >
            {p.text}
          </Link>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </p>
  );
}

export default function Watching({
  shows,
  inProgressCount,
  recentCount,
  hasLogs,
  hasWatchlist,
  discover,
  friends,
  tiles = NEXT_UP_TILES,
  se,
}: {
  shows: WatchingShow[];
  inProgressCount: number;
  recentCount: number;
  // Any TV log at all / any TV show on the watchlist (lib/homeEmpty).
  hasLogs: boolean;
  hasWatchlist: boolean;
  // The Discover row (server-rendered; null when there is nothing to show).
  discover?: ReactNode;
  // The Activity row (and the one-time Bluesky question), under
  // Discover (server-rendered; null when empty).
  friends?: ReactNode;
  // The tiles' look (components/NextUpTile); the default is the app's.
  tiles?: TileVariant;
  // Variant c's S#E# treatment (NextUpTile SeStyle); default SE_STYLE.
  se?: SeStyle;
}) {
  const router = useRouter();
  const [logTarget, setLogTarget] = useState<LogTarget | null>(null);
  const headed = !!discover || !!friends;

  // Shows removed here, hidden at once while the write and the refresh run.
  // One the server no longer sends is forgotten, so a show that comes back
  // (a log, Undo, another device) is shown again.
  const [removed, setRemoved] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    setRemoved((prev) => {
      const next = new Set([...prev].filter((id) => shows.some((s) => s.tmdbId === id)));
      return next.size === prev.size ? prev : next;
    });
  }, [shows]);
  const without = (id: number) => (prev: ReadonlySet<number>) => {
    const next = new Set(prev);
    next.delete(id);
    return next;
  };

  // "Remove from Next up" (/api/next-up/hidden: the shelf item's
  // nextUpHiddenAt), then a refresh so the floor pads from what is left;
  // the toast's Undo puts it back.
  async function remove(show: WatchingShow) {
    setRemoved((prev) => new Set(prev).add(show.tmdbId));
    try {
      await apiJson("/api/next-up/hidden", { method: "POST", json: { tmdbId: show.tmdbId } }, "Couldn't remove it");
    } catch (err) {
      setRemoved(without(show.tmdbId));
      showToast(err instanceof Error && err.message ? err.message : "Couldn't remove it", "warning");
      return;
    }
    showToast("Removed from Next up", "success", { label: "Undo", run: () => void undo(show) });
    router.refresh();
  }

  async function undo(show: WatchingShow) {
    try {
      await apiJson(`/api/next-up/hidden?tmdbId=${show.tmdbId}`, { method: "DELETE" }, "Couldn't undo");
    } catch (err) {
      showToast(err instanceof Error && err.message ? err.message : "Couldn't undo", "warning");
      return;
    }
    setRemoved(without(show.tmdbId));
    router.refresh();
  }

  const visible = shows.filter((s) => !removed.has(s.tmdbId));
  // A card arriving (a watchlist add from Discover's season card, a bump)
  // eases in at its place and the others slide to theirs; one leaving lets
  // the rest slide up (lib/client/flipList; none under reduced motion).
  const grid = useRef<HTMLDivElement>(null);
  useFlipList(grid, visible.map((s) => s.tmdbId).join(","));

  return (
    <Page>
      {/* Phones: room at the bottom so the last cards scroll clear of the
          floating profile + search buttons (AppChrome). */}
      <div className="container mx-auto max-w-3xl px-4 pb-36 pt-3 sm:pb-12">
        {discover}
        {friends}
        <section
          aria-labelledby={headed ? "next-up-heading" : undefined}
          className={headed ? POSTER_ROW_SECTION_GAP : undefined}
        >
          {/* Headed only under a row, so the grid doesn't read as more of
              that row; on its own it is the page, as before. */}
          {headed && (
            <h2 id="next-up-heading" className={`${POSTER_ROW_HEADING_GAP} ${sectionHeading}`}>
              Next up
            </h2>
          )}
          {visible.length === 0 ? (
            <EmptyState
              parts={emptyLine({
                kind: emptyKind(inProgressCount, recentCount),
                hasLogs,
                hasWatchlist,
              })}
            />
          ) : (
            <div ref={grid} className={WATCHING_GRID_CLASS}>
              {visible.map((show) => (
                <WatchingCard
                  key={show.tmdbId}
                  show={show}
                  onLog={setLogTarget}
                  onRemove={() => void remove(show)}
                  variant={tiles}
                  se={se}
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
          // Log tapped (not the check that opened the sheet, so a cancelled
          // sheet costs nothing): the card's next image starts loading, the
          // same /_next/image URL its EpisodeArt will ask for.
          onSubmitting={() => {
            const card = shows.find(
              (s) =>
                s.tmdbId === logTarget.tmdbId &&
                s.next.seasonNumber === logTarget.season &&
                s.next.episodeNumber === logTarget.episode,
            );
            prefetchArt(card?.afterStillUrl, WATCHING_IMAGE_SIZES);
          }}
          onLogged={() => router.refresh()}
          // From home a log is nearly always "just watched this": the
          // picker opens on Time.
          initialPrecision="exact"
        />
      )}
    </Page>
  );
}
