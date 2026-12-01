"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import LogDialog from "@/components/LogDialog";
import type { EpisodeRef } from "@/lib/nextEpisode";

export interface EpisodeLogProps {
  tmdbId: number;
  title: string;
  year: string | null;
  season: number;
  episode: number;
  episodeName: string;
  airDate: string | null;
  watched: EpisodeRef[];
  seasonEpisodeCounts: Record<number, number>;
}

/**
 * The episode page's watched state and log sheet, for EpisodeTitleRow to lay
 * its controls out around (the watched layout differs from the unwatched
 * one, so the row needs the state, not a finished control). Opens the same
 * log sheet as an episode row, with the same catch-up progress. Flips to
 * watched as soon as the sheet reports success; router.refresh() then
 * re-reads the authoritative state. `null` (signed out): no control.
 */
export function useEpisodeLog(props: EpisodeLogProps | null): {
  isWatched: boolean;
  open: () => void;
  dialog: ReactNode;
} {
  const router = useRouter();
  const [isOpen, setOpen] = useState(false);
  const [justLogged, setJustLogged] = useState(false);

  if (!props) return { isWatched: false, open: () => {}, dialog: null };
  const { watched, season, episode } = props;

  const serverWatched = watched.some(
    (w) => w.seasonNumber === season && w.episodeNumber === episode,
  );
  const isWatched = serverWatched || justLogged;

  const dialog = isOpen && (
    <LogDialog
      target={{
        tmdbId: props.tmdbId,
        mediaType: "tv",
        title: props.title,
        year: props.year,
        season,
        episode,
        episodeName: props.episodeName,
        airDate: props.airDate,
        watched: isWatched,
        progress: {
          watched:
            justLogged && !serverWatched
              ? [...watched, { seasonNumber: season, episodeNumber: episode }]
              : watched,
          seasonEpisodeCounts: props.seasonEpisodeCounts,
        },
      }}
      onClose={() => setOpen(false)}
      onLogged={() => {
        setJustLogged(true);
        router.refresh();
      }}
      onEdited={({ unwatched }) => {
        if (unwatched) setJustLogged(false);
      }}
    />
  );

  return { isWatched, open: () => setOpen(true), dialog };
}
