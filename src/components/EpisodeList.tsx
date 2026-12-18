"use client";

import { Suspense, use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import LogDialog, { LogTarget } from "@/components/LogDialog";
import EpisodeArt from "@/components/EpisodeArt";
import { HEART_ON } from "@/components/FavoriteButton";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { LogControl, episodeKey } from "@/components/WatchedMarkers";
import { episodeMetaLabel } from "@/lib/format";
import { episodeHref } from "@/lib/routes";
import type { EpisodeRef } from "@/lib/nextEpisode";
import { earlierWhen, formatWatchWhen, type WatchWhen } from "@/lib/watchDate";
import { showToast } from "@/components/Toaster";
import { canRequestRate, requestRate } from "@/lib/client/rateRequests";
import { ratingRkey } from "@/lib/ratings";
import { seasonJustFinished } from "@/lib/seasonFinished";

export interface EpisodeRow {
  episodeNumber: number;
  name: string;
  airDate: string | null;
  // Minutes, from the season listing; null when TMDB has none.
  runtime: number | null;
  stillUrl: string | null;
}

// "Jun 2, 2025" for a watch time, in the viewer's timezone ("Mar 2019" /
// "2019" when only that much is known). Rendered only after mount (like
// WatchedAgo): the server can't know the viewer's timezone, so formatting it
// there would mismatch at hydration.
function LocalDate({ when }: { when: WatchWhen | undefined }) {
  const [text, setText] = useState("");
  const iso = when?.watchedAt;
  const precision = when?.watchedAtPrecision;
  useEffect(() => {
    setText(
      formatWatchWhen({ watchedAt: iso ?? "", watchedAtPrecision: precision }, (d) =>
        d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
      ),
    );
  }, [iso, precision]);
  return <>{text}</>;
}

// watchedAt "" is a watch with no date ("date unknown"), earlier than any
// dated one; undefined is no watch known.
function earliest(a: WatchWhen | undefined, b: WatchWhen | undefined) {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return earlierWhen(a, b);
}

// The first-watched date under "Watched": the earlier of the server's
// (streamed in from the diary index) and one just logged on this page.
function FirstWatched({
  dates,
  dateKey,
  local,
}: {
  dates: Promise<Record<string, WatchWhen>> | undefined;
  dateKey: string;
  local: WatchWhen | undefined;
}) {
  const server = dates ? use(dates)[dateKey] : undefined;
  return <LocalDate when={earliest(server, local)} />;
}

/**
 * One season's episodes as rows: a still thumbnail, number, title and air
 * date · runtime linking to the episode page, plus the Log / Watched control
 * on the right (outside the links). A watched episode's control is plain text
 * — a green "✓ Watched" over the date it was first watched, lined up with the
 * title and air-date lines — and is still the button that logs it again. Used
 * by the season page and, for a show with a single season, inline on the show
 * page. Owns the log sheet, with the same in-place flip + refresh the old
 * expandable season list had.
 */
export default function EpisodeList({
  tmdbId,
  title,
  year,
  seasonNumber,
  episodes,
  backdropUrl,
  posterUrl,
  watched,
  seasonEpisodeCounts,
  signedIn,
  today,
  firstWatched,
  favoriteEpisodes = [],
}: {
  tmdbId: number;
  title: string;
  year: string | null;
  seasonNumber: number;
  episodes: EpisodeRow[];
  // Show art for episodes without a still (EpisodeArt's fallback order).
  backdropUrl: string | null;
  posterUrl: string | null;
  watched: EpisodeRef[];
  seasonEpisodeCounts: Record<number, number>;
  signedIn: boolean;
  today: string;
  // First watch per "<season>-<episode>", streamed from the diary index
  // (watchedAt "" when first watched on an unknown date); until it lands (or
  // without it, or undated) the date line stays blank.
  firstWatched?: Promise<Record<string, WatchWhen>>;
  // Episode numbers in this season that are favorites: a small filled heart
  // on the row (the toggle itself is on the episode page).
  favoriteEpisodes?: number[];
}) {
  const router = useRouter();
  const favorites = useMemo(() => new Set(favoriteEpisodes), [favoriteEpisodes]);
  const [logTarget, setLogTarget] = useState<LogTarget | null>(null);
  // Episode key -> when the watch logged here was watched.
  const [justLogged, setJustLogged] = useState<Record<string, WatchWhen>>({});

  // Episodes logged here are merged over the server-rendered set so a row
  // flips immediately; router.refresh() then brings back the authoritative
  // list (which also covers episodes a catch-up backfilled).
  const watchedKeys = useMemo(() => {
    const keys = new Set(
      watched.map((w) => episodeKey(w.seasonNumber, w.episodeNumber)),
    );
    for (const key of Object.keys(justLogged)) keys.add(key);
    return keys;
  }, [watched, justLogged]);

  if (episodes.length === 0) {
    return <p className="text-sm text-gray-500">No episodes yet.</p>;
  }

  return (
    <>
      <ul className="divide-y divide-gray-800/70">
        {episodes.map((ep) => {
          const label = `S${seasonNumber}E${ep.episodeNumber}`;
          const key = episodeKey(seasonNumber, ep.episodeNumber);
          const isWatched = watchedKeys.has(key);
          const href = episodeHref(tmdbId, seasonNumber, ep.episodeNumber);
          const openLog = () =>
            setLogTarget({
              tmdbId,
              mediaType: "tv",
              title,
              year,
              season: seasonNumber,
              episode: ep.episodeNumber,
              episodeName: ep.name,
              airDate: ep.airDate,
              watched: isWatched,
              progress: {
                watched: [...watchedKeys].map((k) => {
                  const [s, e] = k.split("-").map(Number);
                  return { seasonNumber: s, episodeNumber: e };
                }),
                seasonEpisodeCounts,
              },
            });
          return (
            <li key={ep.episodeNumber} className="group flex items-center gap-3 py-2.5">
              {/* The thumbnail is a second link to the same page, kept out of
                  the tab order and the accessibility tree: the text link
                  below is the row's one real link. Splitting them lets the
                  text and the control on the right share a bottom edge, so
                  "Watched" and its date line up with the title and air date. */}
              <Link
                href={href}
                prefetch={false}
                tabIndex={-1}
                aria-hidden="true"
                className="shrink-0"
              >
                <EpisodeArt
                  stillUrl={ep.stillUrl}
                  backdropUrl={backdropUrl}
                  posterUrl={posterUrl}
                  sizes="112px"
                  className="!w-24 shrink-0 rounded sm:!w-28"
                />
              </Link>
              <div className="flex min-w-0 flex-1 items-end gap-3">
                <Link href={href} prefetch={false} className="min-w-0 flex-1">
                  <span
                    className={`line-clamp-2 text-sm leading-snug group-hover:text-white ${
                      isWatched ? "text-gray-400" : ""
                    }`}
                  >
                    <span className="tabular-nums text-gray-500">
                      {ep.episodeNumber}.{" "}
                    </span>
                    {ep.name}
                  </span>
                  <span className="mt-0.5 block truncate text-xs text-gray-500">
                    {favorites.has(ep.episodeNumber) && (
                      <>
                        <HeartIcon
                          filled
                          className={`mr-1 inline-block h-3 w-3 align-[-1.5px] ${HEART_ON}`}
                        />
                        <span className="sr-only">Favorite. </span>
                      </>
                    )}
                    {episodeMetaLabel(ep.airDate, ep.runtime, today)}
                  </span>
                </Link>
                {signedIn &&
                  (isWatched ? (
                    // Two plain lines, no pill: the title line's height over
                    // the air-date line's. The negative margin grows the tap
                    // target (>= 44px) without moving the text.
                    <button
                      type="button"
                      onClick={openLog}
                      aria-label={`Log again ${label}`}
                      className="-my-2 -mr-2 flex shrink-0 flex-col items-end py-2 pl-2 pr-2 text-right transition-opacity active:opacity-70"
                    >
                      <span className="flex h-[1.203125rem] items-center gap-1 text-xs font-medium text-green-300">
                        <CheckIcon strokeWidth={3} className="h-3 w-3" />
                        Watched
                      </span>
                      <span className="mt-0.5 h-4 whitespace-nowrap text-xs text-gray-500">
                        <Suspense fallback={<LocalDate when={justLogged[key]} />}>
                          <FirstWatched
                            dates={firstWatched}
                            dateKey={key}
                            local={justLogged[key]}
                          />
                        </Suspense>
                      </span>
                    </button>
                  ) : (
                    <span className="self-center">
                      <LogControl label={label} onClick={openLog} />
                    </span>
                  ))}
              </div>
            </li>
          );
        })}
      </ul>

      {logTarget && (
        <LogDialog
          target={logTarget}
          onClose={() => setLogTarget(null)}
          onLogged={(when, { caughtUp }) => {
            const key = episodeKey(logTarget.season, logTarget.episode);
            setJustLogged((prev) => ({
              ...prev,
              [key]: earliest(prev[key], when) ?? when,
            }));
            // The season's last unwatched aired episode: offer its rating
            // (in place of the log sheet's toast, which said the same "Logged").
            const rateKey = ratingRkey({ tmdbId, season: seasonNumber, episode: null });
            if (
              canRequestRate(rateKey) &&
              seasonJustFinished({
                episodes,
                watchedBefore: watchedKeys,
                logged: logTarget.episode,
                season: seasonNumber,
                caughtUp,
                today,
              })
            ) {
              showToast(`Logged ${title}. Season finished.`, "success", {
                label: "Rate season",
                run: () => requestRate(rateKey),
              });
            }
            router.refresh();
          }}
          onEdited={({ unwatched }) => {
            if (!unwatched) return;
            // A log made here and then deleted must not keep the row
            // flipped; the refresh brings the shelf's own answer.
            const key = episodeKey(logTarget.season, logTarget.episode);
            setJustLogged((prev) => {
              const next = { ...prev };
              delete next[key];
              return next;
            });
          }}
        />
      )}
    </>
  );
}
