"use client";

import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ShowListState } from "@/lib/atproto/records";
import { Sheet, SheetClose, SheetHandle } from "@/components/ui/Sheet";
import { useSheetDismissDrag } from "@/lib/client/useSheetDismissDrag";
import { useWatchlist } from "@/components/WatchlistButton";
import { ListSheet } from "@/components/AddToList";
import { shareLink } from "@/components/ShareButton";
import { MoreIcon } from "@/components/ui/icons/MoreIcon";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { ListAddIcon } from "@/components/ui/icons/ListAddIcon";
import { ShareIcon } from "@/components/ui/icons/ShareIcon";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";

/**
 * The show page's "..." (the "hero" header, src/app/show/[tmdbId]/page.tsx):
 * a round glass button in the header row, at the right, opening a bottom
 * sheet titled with the show and its year, with the actions the header no
 * longer shows: Watchlist (its state, a tap toggles it; the sheet stays
 * open), Add to list (the list picker, AddToList's sheet, in its place),
 * and Share (the system share sheet, as ShareButton). `watchlist` null: no
 * watchlist row (a fully watched show, as WatchlistButton). Closes on a
 * swipe down, a tap outside, × or Escape, like the other sheets.
 */
export default function ShowActions({
  tmdbId,
  title,
  year,
  path,
  watchlist,
  lists,
}: {
  tmdbId: number;
  title: string;
  year: string | null;
  path: string;
  watchlist: ShowListState | null;
  /** The Add to list row (signed in). */
  lists: boolean;
}) {
  const [open, setOpen] = useState<"actions" | "lists" | null>(null);
  // Held here, not in the sheet, so the state survives closing it.
  const wl = useWatchlist(tmdbId, title, watchlist ?? "none");
  const showWatchlist = watchlist !== null && wl.state !== "watched";
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen("actions")}
        aria-label="More"
        aria-haspopup="dialog"
        className="glass-float glass-float-icon pointer-events-auto relative flex h-10 w-10 items-center justify-center rounded-full transition-transform before:absolute before:-inset-1 before:content-[''] active:scale-95"
        data-show-actions
      >
        <MoreIcon size={22} />
      </button>
      {open === "actions" &&
        createPortal(
          <ActionsSheet
            title={title}
            year={year}
            watchlist={showWatchlist ? wl : null}
            onLists={lists ? () => setOpen("lists") : null}
            onShare={() => {
              void shareLink(title, path);
              setOpen(null);
            }}
            onClose={() => setOpen(null)}
          />,
          document.body,
        )}
      {open === "lists" && createPortal(<ListSheet tmdbId={tmdbId} title={title} onClose={() => setOpen(null)} />, document.body)}
    </>
  );
}

const rowClass =
  "flex min-h-12 w-full items-center gap-3.5 py-2 text-left text-[15px] text-gray-100 transition-opacity active:opacity-70 disabled:opacity-50";
const iconClass = "h-[22px] w-[22px] shrink-0 text-gray-300";

function ActionsSheet({
  title,
  year,
  watchlist,
  onLists,
  onShare,
  onClose,
}: {
  title: string;
  year: string | null;
  watchlist: ReturnType<typeof useWatchlist> | null;
  onLists: (() => void) | null;
  onShare: () => void;
  onClose: () => void;
}) {
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dismissDrag = useSheetDismissDrag({ panelRef, scrollRef: listRef, headerRef, onClose });
  return (
    <Sheet onClose={onClose} panelRef={panelRef} maxHeight="max-h-[80dvh]" labelledBy={headingId} panelProps={dismissDrag}>
      <div ref={headerRef} className="shrink-0">
        <SheetHandle />
        <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-4 sm:pt-6">
          <div id={headingId} className="min-w-0">
            <h2 className="truncate text-lg font-semibold leading-tight">{title}</h2>
            {year && <p className="mt-1 text-sm text-gray-400">{year}</p>}
          </div>
          <SheetClose onClick={onClose} />
        </div>
      </div>
      <div ref={listRef} className="sheet-pad-bottom min-h-0 flex-1 overflow-y-auto overscroll-contain px-5" data-show-actions-sheet>
        <ul className="divide-y divide-white/5">
          {watchlist && (
            <li>
              <button
                type="button"
                onClick={() => void watchlist.toggle()}
                disabled={watchlist.busy}
                aria-pressed={watchlist.onWatchlist}
                className={rowClass}
              >
                <BookmarkIcon filled={watchlist.onWatchlist} className={iconClass} />
                <span className="min-w-0 flex-1">
                  {watchlist.onWatchlist ? "On watchlist" : "Add to watchlist"}
                  {watchlist.error && <span className="block text-xs text-red-300">{watchlist.error}</span>}
                </span>
                <span className={`shrink-0 ${watchlist.onWatchlist ? "text-white" : "text-transparent"}`}>
                  <CheckIcon strokeWidth={2.2} className="h-5 w-5" />
                </span>
              </button>
            </li>
          )}
          {onLists && (
            <li>
              <button type="button" onClick={onLists} aria-haspopup="dialog" className={rowClass}>
                <ListAddIcon className={iconClass} />
                <span className="min-w-0 flex-1">Add to list</span>
                <ChevronRightIcon className="h-4 w-4 shrink-0 text-gray-500" />
              </button>
            </li>
          )}
          <li>
            <button type="button" onClick={onShare} className={rowClass}>
              <ShareIcon className={iconClass} />
              <span className="min-w-0 flex-1">Share</span>
            </button>
          </li>
        </ul>
      </div>
    </Sheet>
  );
}
