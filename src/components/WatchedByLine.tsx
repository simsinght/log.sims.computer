"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Image from "next/image";
import Link from "next/link";
import { Sheet, SheetClose, SheetHandle } from "@/components/ui/Sheet";
import { WatchDate } from "@/components/DiaryNotes";
import { initials } from "@/lib/format";
import { noteHref, profileHref } from "@/lib/routes";
import type { Watcher } from "@/lib/notesHere";

const SHOWN = 5;

function Face({ p, size }: { p: Watcher; size: number }) {
  return (
    <span
      className="relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] font-semibold text-gray-300 ring-2 ring-background"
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
 * "Watched by": small overlapping avatars of the people you follow on tvlog
 * who logged this (up to five, then "+N"), and "Watched by alex and 2
 * others" when that fits on the line. A tap opens the list.
 */
export default function WatchedByLine({ people, total, what }: { people: Watcher[]; total: number; what: string }) {
  const [open, setOpen] = useState(false);
  const textRef = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) return;
    const check = () => setFits(el.scrollWidth <= el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (people.length === 0) return null;
  const first = people[0].name;
  const others = total - 1;
  const text = others === 0 ? `Watched by ${first}` : `Watched by ${first} and ${others} ${others === 1 ? "other" : "others"}`;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`${text}. Show who`}
        className="-mx-1 mt-3 flex min-h-11 w-[calc(100%+0.5rem)] min-w-0 items-center gap-2 px-1 text-left text-xs text-gray-500 transition-colors hover:text-gray-300"
        data-watched-by
      >
        <span className="flex shrink-0 items-center -space-x-1.5">
          {people.slice(0, SHOWN).map((p) => (
            <Face key={p.did} p={p} size={20} />
          ))}
        </span>
        {total > SHOWN && <span className="shrink-0 tabular-nums">+{total - SHOWN}</span>}
        <span ref={textRef} className={`min-w-0 flex-1 whitespace-nowrap overflow-hidden ${fits ? "" : "invisible"}`}>
          {text}
        </span>
      </button>
      {open && createPortal(<WatchersSheet people={people} total={total} what={what} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function WatchersSheet({ people, total, what, onClose }: { people: Watcher[]; total: number; what: string; onClose: () => void }) {
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  return (
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[70dvh]" labelledBy={headingId}>
      <div className="shrink-0">
        <SheetHandle />
        <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-4 sm:pt-6">
          <div id={headingId} className="min-w-0">
            <h2 className="text-lg font-semibold leading-tight">Watched by</h2>
            <p className="mt-1 truncate text-sm text-gray-400">{what}</p>
          </div>
          <SheetClose onClick={onClose} />
        </div>
      </div>
      <div className="sheet-pad-bottom min-h-0 flex-1 overflow-y-auto overscroll-contain px-5" data-watched-by-list>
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
              </Link>
            </li>
          ))}
        </ul>
        {total > people.length && <p className="py-3 text-xs text-gray-600">And {total - people.length} more.</p>}
      </div>
    </Sheet>
  );
}
