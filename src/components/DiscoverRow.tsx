"use client";

import { useState } from "react";
import Image from "next/image";
import { PosterRowSection, type PosterRowItem } from "@/components/PosterRow";
import { CloseIcon } from "@/components/ui/icons/CloseIcon";
import type { DiscoverItem, DiscoverPerson } from "@/lib/discover";
import { apiFetch } from "@/lib/client/apiFetch";
import { showHref } from "@/lib/routes";

/**
 * The home's Discover row (lib/discover, lib/discoverServer): posters only,
 * what the people the viewer follows on tvlog watched first, then fill.
 * On a poster's lower edge, a small overlapping stack of the avatars of
 * those people who watched it (at most 3; no names, no count); their names
 * are only in the link's accessible name. A small x on a poster hides that
 * show from the row for good (server-side). Nothing to show: no section.
 */
export default function DiscoverRow({ shows }: { shows: DiscoverItem[] }) {
  const [hidden, setHidden] = useState<Set<number>>(new Set());
  function hide(show: DiscoverItem) {
    setHidden((s) => new Set(s).add(show.tmdbId));
    void apiFetch("/api/discover/dismiss", { method: "POST", json: { tmdbId: show.tmdbId }, keepalive: true }).catch(
      () => {},
    );
  }
  const visible = shows.filter((s) => !hidden.has(s.tmdbId));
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
          label: labelFor(show),
          overlay: (
            <>
              {show.people.length > 0 && <Watchers people={show.people} />}
              {/* The Activity tiles' x (same size and glyph), on the poster's
                  top-right corner in a 32px target (the poster stays the
                  link); translucent rather than ringed, so twenty stay quiet. */}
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
            </>
          ),
        }),
      )}
    />
  );
}

/** "Severance, watched by Sam and Alex" (names only where known). */
function labelFor(show: DiscoverItem): string {
  if (show.people.length === 0) return show.title;
  const names = show.people.map((p) => p.name).filter((n): n is string => !!n);
  if (names.length === 0) return `${show.title}, watched by people you follow`;
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${show.title}, watched by ${list}`;
}

/**
 * The avatars on the poster's lower-left edge: plain 18px circles, each
 * with a thin dark ring so it reads against any poster, overlapping by a
 * third. Decorative (the link's name carries it) and not a tap target.
 */
function Watchers({ people }: { people: DiscoverPerson[] }) {
  return (
    <span aria-hidden className="pointer-events-none absolute bottom-1 left-1 z-10 flex -space-x-1.5">
      {people.map((p, i) => (
        <span
          key={i}
          className="relative h-[18px] w-[18px] shrink-0 overflow-hidden rounded-full bg-[#2a2a2a] ring-[1.5px] ring-black/80"
        >
          {p.avatar && <Image src={p.avatar} alt="" fill sizes="18px" loading="lazy" className="object-cover" />}
        </span>
      ))}
    </span>
  );
}
