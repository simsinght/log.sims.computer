"use client";

import Link from "next/link";
import { personHref } from "@/lib/routes";
import { initials } from "@/lib/format";
import { useLayoutEffect, useRef, useState } from "react";
import SegmentedControl from "@/components/ui/SegmentedControl";
import type { TmdbPerson } from "@/lib/tmdb";
import { sectionHeading } from "@/components/ui/headings";
import { Poster } from "@/components/ui/Poster";

export interface PeopleGroup {
  id: string;
  label: string;
  people: TmdbPerson[];
}

function PersonCard({
  person,
  showEpisodes,
}: {
  person: TmdbPerson;
  showEpisodes: boolean;
}) {
  return (
    <li className="w-24 shrink-0 snap-start">
      <Link href={personHref(person.id)} prefetch={false} className="block">
        <Poster
          url={person.profileUrl}
          art="profile"
          fallback={
            <span
              aria-hidden
              className="flex h-full items-center justify-center text-xl font-medium text-gray-500"
            >
              {initials(person.name)}
            </span>
          }
        />
        {/* The lines flow from the top: a two-line name makes only its
            own card taller (no height reserved across cards). */}
        <p className="mt-2 line-clamp-2 text-sm leading-5">
          {person.name}
        </p>
        <p className="line-clamp-2 text-xs leading-4 text-gray-400">
          {person.role}
        </p>
        {showEpisodes && person.episodeCount ? (
          <p className="truncate text-xs leading-4 text-gray-600">
            {`${person.episodeCount} ${person.episodeCount === 1 ? "episode" : "episodes"}`}
          </p>
        ) : null}
      </Link>
    </li>
  );
}

/**
 * People (cast, support (TMDB guest stars), crew) as one horizontally scrolling row of
 * cards, each a link to that person's page. With more than one non-empty group, a segmented control (a tablist)
 * switches which group the row shows; with one it is just a heading; with
 * none the section isn't rendered. Every group arrives as props, so
 * switching never fetches.
 *
 * The row bleeds out of the page's 16px side padding (-mx-4) and puts it back
 * as padding + scroll padding, so the first card lines up with the text above
 * and the last card can scroll fully clear of the edge.
 */
export default function PeopleRow({
  groups,
  idPrefix,
  label = "Cast & crew",
  initialId,
}: {
  // In display order (Cast | Support | Crew on every page).
  groups: PeopleGroup[];
  idPrefix: string;
  label?: string;
  // The group selected on load when it has people; else the first
  // non-empty group.
  initialId?: string;
}) {
  const visible = groups.filter((g) => g.people.length > 0);
  const [selectedId, setSelectedId] = useState(
    (visible.find((g) => g.id === initialId) ?? visible[0])?.id ?? "",
  );
  const rowRef = useRef<HTMLUListElement>(null);

  // A new group starts at its first card.
  useLayoutEffect(() => {
    if (rowRef.current) rowRef.current.scrollLeft = 0;
  }, [selectedId]);

  if (visible.length === 0) return null;
  const selected = visible.find((g) => g.id === selectedId) ?? visible[0];
  const tabbed = visible.length > 1;
  const tabId = (g: PeopleGroup) => `${idPrefix}-tab-${g.id}`;
  const panelId = `${idPrefix}-panel`;
  const headingId = `${idPrefix}-heading`;


  const showEpisodes = selected.people.some((p) => p.episodeCount);

  return (
    <section aria-labelledby={headingId} className="mt-8">
      {tabbed ? (
        <>
          {/* A header row like the Notes section's: "People" on the left,
              the shared compact control at the right (the same size as
              Notes'), each segment with its count, the selection sliding. */}
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 id={headingId} className={`shrink-0 ${sectionHeading}`}>
              People
            </h2>
            <SegmentedControl
              label={label}
              segments={visible.map((g) => ({ value: g.id, label: g.label, count: g.people.length, id: tabId(g) }))}
              value={selected.id}
              onChange={setSelectedId}
              panelId={panelId}
              size="compact"
              dense={visible.length > 2}
            />
          </div>
        </>
      ) : (
        <h2 id={headingId} className={`mb-3 ${sectionHeading}`}>
          {selected.label}
          <span className="ml-2 font-normal normal-case tracking-normal text-gray-600">
            {selected.people.length}
          </span>
        </h2>
      )}
      <div
        id={tabbed ? panelId : undefined}
        role={tabbed ? "tabpanel" : undefined}
        aria-labelledby={tabbed ? tabId(selected) : undefined}
      >
        <ul
          ref={rowRef}
          // Focusable so the row can be scrolled with the arrow keys.
          tabIndex={0}
          aria-label={tabbed ? undefined : selected.label}
          className="no-scrollbar -mx-4 flex items-start snap-x snap-proximity scroll-pl-4 gap-3 overflow-x-auto overscroll-x-contain pl-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/40"
        >
          {selected.people.map((p, i) => (
            <PersonCard
              key={`${p.id}-${i}`}
              person={p}
              showEpisodes={showEpisodes}
            />
          ))}
          {/* With the 12px gap, restores the 16px right inset at the end of
              the row (end padding on a scroller is unreliable in Safari). */}
          <li aria-hidden className="w-1 shrink-0" />
        </ul>
      </div>
    </section>
  );
}
