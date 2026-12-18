"use client";

import { useSheetDismissDrag } from "@/lib/client/useSheetDismissDrag";
import { HEART_ON } from "@/components/FavoriteButton";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { StarIcon } from "@/components/ui/icons/StarIcon";
import { starsLabel } from "@/lib/ratings";
import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import Link from "next/link";
import { Sheet, SheetClose, SheetHandle } from "@/components/ui/Sheet";
import { WatchDate } from "@/components/DiaryNotes";
import { initials } from "@/lib/format";
import { noteHref, profileHref } from "@/lib/routes";
import type { Watcher } from "@/lib/notesHere";

// Three faces, then "+N" (the trial placement shares the controls row).
const SHOWN = 3;

function Face({ p, size }: { p: Watcher; size: number }) {
  return (
    <span
      className="relative flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] font-semibold text-gray-300 ring-2 ring-background"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
    >
      {p.avatar ? (
        <Image src={p.avatar} alt="" fill sizes={`${size}px`} className="object-cover" />
      ) : (
        <span aria-hidden>{initials(p.name).slice(0, 1)}</span>
      )}
    </span>
  );
}

/**
 * "Watched by": the people you follow on tvlog who logged this, as avatars
 * only: a tight overlapping stack (24px, each tucked a third under the one
 * before it, the newest on top at the left, a ring in the page colour so
 * the overlap reads), up to three, then a small grey "+N". No names and no
 * visible label: the sheet a tap opens is titled "Watched by" and lists
 * them; screen readers get "Watched by N people you follow".
 */
export default function WatchedByLine({ people, total, what, className = "" }: { people: Watcher[]; total: number; what: string; className?: string }) {
  const [open, setOpen] = useState(false);
  if (people.length === 0) return null;
  const shown = people.slice(0, SHOWN);
  const label = `Watched by ${total} ${total === 1 ? "person" : "people"} you follow`;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={label}
        className={`-mx-1 flex min-h-11 items-center gap-1.5 px-1 text-xs text-gray-500 transition-opacity active:opacity-70 ${className}`}
        data-watched-by
      >
        <span className="flex items-center" aria-hidden>
          {shown.map((p, i) => (
            <span key={p.did} className={i > 0 ? "-ml-2" : ""} style={{ zIndex: shown.length - i }}>
              <Face p={p} size={24} />
            </span>
          ))}
        </span>
        {total > SHOWN && (
          <span aria-hidden className="tabular-nums" data-watched-by-more>
            +{total - SHOWN}
          </span>
        )}
      </button>
      {open && createPortal(<WatchersSheet people={people} total={total} what={what} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function WatchersSheet({ people, total, what, onClose }: { people: Watcher[]; total: number; what: string; onClose: () => void }) {
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Swipe down to close, as the other sheets: from the header, or the list
  // while it is scrolled to its top.
  const dismissDrag = useSheetDismissDrag({ panelRef, scrollRef: listRef, headerRef, onClose });
  return (
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[70dvh]" labelledBy={headingId} panelProps={dismissDrag}>
      <div ref={headerRef} className="shrink-0">
        <SheetHandle />
        <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-4 sm:pt-6">
          <div id={headingId} className="min-w-0">
            <h2 className="text-lg font-semibold leading-tight">Watched by</h2>
            <p className="mt-1 truncate text-sm text-gray-400">{what}</p>
          </div>
          <SheetClose onClick={onClose} />
        </div>
      </div>
      <div ref={listRef} className="sheet-pad-bottom min-h-0 flex-1 overflow-y-auto overscroll-contain px-5" data-watched-by-list>
        <ul className="divide-y divide-white/5">
          {people.map((p) => (
            <li key={p.did}>
              <Link
                href={p.noteRkey ? noteHref(p.did, p.noteRkey) : profileHref(p.handle ?? p.did)}
                prefetch={false}
                onClick={onClose}
                className="flex min-h-12 items-center gap-3 py-2"
              >
                <Face p={p} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] text-gray-100">{p.name}</span>
                  <span className="block truncate text-xs text-gray-500">
                    <WatchDate iso={p.lastAt} short />
                    {p.noteRkey && " · Note"}
                  </span>
                </span>
                {/* Their heart and rating of this very subject, quiet, at the right. */}
                {(p.favorite || p.rating !== undefined) && (
                  <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-gray-400" data-watcher-marks>
                    {p.favorite && (
                      <>
                        <HeartIcon filled className={`block h-3 w-3 ${HEART_ON}`} />
                        <span className="sr-only">Favorite. </span>
                      </>
                    )}
                    {p.rating !== undefined && (
                      <span className="flex items-center gap-0.5">
                        <StarIcon filled size={10} className="block" />
                        <span className="sr-only">Rated </span>
                        {starsLabel(p.rating)}
                      </span>
                    )}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
        {total > people.length && <p className="py-3 text-xs text-gray-600">And {total - people.length} more.</p>}
      </div>
    </Sheet>
  );
}
