"use client";

import { useState } from "react";
import { PosterRowSection, type PosterRowItem } from "@/components/PosterRow";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import { DISCOVER_CAPTIONS, type DiscoverItem } from "@/lib/discover";
import { apiFetch } from "@/lib/client/apiFetch";
import { showHref } from "@/lib/routes";

/**
 * The home's Discover row (lib/discover, lib/discoverServer): the viewer's
 * personal mix (new seasons of shows they watch, then what people they
 * follow watched, shows like theirs and trending, interleaved), each poster
 * opening the show page. With DISCOVER_CAPTIONS "B", one quiet line under
 * each poster says why it is there (none for trending); "A" is posters
 * only (the title is each link's accessible name). A small x on a poster
 * hides that show from the row for good (server-side). Nothing to show: no
 * section at all.
 */
export default function DiscoverRow({
  shows,
  captions: variant = DISCOVER_CAPTIONS,
}: {
  shows: DiscoverItem[];
  // Dev screenshots only (?discoverCaptions=A|B); otherwise the constant.
  captions?: "A" | "B";
}) {
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  function hide(show: DiscoverItem) {
    setHidden((s) => new Set(s).add(show.tmdbId));
    void apiFetch("/api/discover/dismiss", { method: "POST", json: { tmdbId: show.tmdbId }, keepalive: true }).catch(
      () => {},
    );
  }
  const visible = shows.filter((s) => !hidden.has(s.tmdbId));
  // Captions only when some poster has a reason (a trending-only row has none).
  const captions = variant === "B" && visible.some((s) => s.reason);
  return (
    <PosterRowSection
      id="discover"
      heading="Discover"
      data-discover
      items={visible.map(
        (show): PosterRowItem => ({
          key: show.tmdbId,
          href: showHref(show.tmdbId),
          posterUrl: show.posterUrl,
          label: show.reason && captions ? `${show.title}, ${show.reason}` : show.title,
          caption: captions ? (
            <span aria-hidden className="block h-4 truncate text-xs leading-4 text-gray-500">
              {show.reason ?? ""}
            </span>
          ) : undefined,
          // The Activity tiles' x (same size and glyph), on the poster's
          // top-right corner in a 32px target (the poster stays the link);
          // translucent rather than ringed, so twenty of them stay quiet.
          overlay: (
            <button
              type="button"
              onClick={() => hide(show)}
              aria-label={`Hide ${show.title}`}
              className="absolute right-0 top-0 z-10 flex h-8 w-8 items-start justify-end p-1"
            >
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-black/55 text-gray-300">
                <CloseIcon className="h-3 w-3" strokeWidth={2.5} />
              </span>
            </button>
          ),
        }),
      )}
    />
  );
}
