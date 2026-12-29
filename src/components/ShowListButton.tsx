"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ShowListState } from "@/lib/atproto/records";
import type { ListMembership } from "@/lib/lists";
import { useWatchlist } from "@/components/WatchlistButton";
import { ListSheet, type ListsAnswer } from "@/components/AddToList";
import { ListMarkIcon, type ListMarkDesign } from "@/components/ui/icons/ListMarkIcon";

/** Where the show is, as the control shows it (also a preview's stand-in). */
export type ListPlacement = "none" | "watchlist" | "custom" | "both";

/**
 * The show page's list control ("hero" header), after the heart and Log,
 * in their family (22px, stroke 1.6, grey-500, a 44px tap area pulled back
 * in, a dim on press): one button, one glyph (ListMarkIcon: the bookmark
 * ribbon and the list glyph in one; `glyph` picks the drawing). The ribbon
 * fills on the watchlist; the plus becomes a tick on a custom list.
 *
 * A tap opens the list picker (AddToList's sheet) with Watchlist as its
 * first row. `mode` "auto": on a show that is on nothing at all (no shelf,
 * no custom list), opening the picker puts it on the watchlist at once,
 * ticked (untick to undo); "confirm": the Watchlist row is only lit as the
 * suggestion.
 *
 * `watchlist` null (a fully watched show, as WatchlistButton): no Watchlist
 * row; the picker offers custom lists only. The account's lists are read
 * once after the page loads (GET /api/lists?tmdbId=), for the glyph and so
 * the picker opens without waiting. `preview` (preview builds only) fakes
 * the placement for display: nothing is read or written, taps do nothing.
 */
export default function ShowListButton({
  tmdbId,
  title,
  watchlist,
  glyph = "a",
  mode = "auto",
  preview,
}: {
  tmdbId: number;
  title: string;
  watchlist: ShowListState | null;
  glyph?: ListMarkDesign;
  mode?: "auto" | "confirm";
  preview?: ListPlacement;
}) {
  const wl = useWatchlist(tmdbId, title, watchlist ?? "none");
  const offer = watchlist !== null && wl.state !== "watched";
  const [answer, setAnswer] = useState<ListsAnswer | null>(null);
  const [open, setOpen] = useState(false);
  const loading = useRef<Promise<ListsAnswer> | null>(null);

  function loadLists(): Promise<ListsAnswer> {
    loading.current ??= fetch(`/api/lists?tmdbId=${tmdbId}`).then(async (res) => {
      if (!res.ok) throw new Error("lists");
      return (await res.json()) as ListsAnswer;
    });
    return loading.current;
  }

  useEffect(() => {
    if (preview) return;
    let live = true;
    loadLists()
      .then((a) => live && setAnswer(a))
      .catch(() => {
        // The picker reads them again when it opens.
        loading.current = null;
      });
    return () => {
      live = false;
    };
    // Once per show page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tmdbId, preview]);

  const onLists = preview
    ? preview === "custom" || preview === "both"
      ? 2
      : 0
    : (answer?.lists.filter((l) => l.has).length ?? 0);
  const onWatchlist = preview ? preview === "watchlist" || preview === "both" : offer && wl.onWatchlist;

  async function openPicker() {
    if (preview) return;
    setOpen(true);
    // Single, on nothing at all: straight onto the watchlist (the shelf says
    // "none": not watching, watched or watchlisted; and no custom list).
    if (mode !== "auto" || !offer || wl.state !== "none" || wl.busy) return;
    try {
      const a = answer ?? (await loadLists());
      if (!a.lists.some((l) => l.has)) void wl.toggle();
    } catch {
      // Lists unknown: don't guess; the picker is open to choose.
    }
  }

  const listsLabel = `${onLists} ${onLists === 1 ? "list" : "lists"}`;
  const button =
    "-m-[11px] shrink-0 p-[11px] text-gray-500 transition-colors hover:text-gray-300 active:opacity-70 disabled:opacity-50";

  const sheet =
    open &&
    createPortal(
      <ListSheet
        tmdbId={tmdbId}
        title={title}
        preloaded={answer}
        onLists={(lists: ListMembership[]) => setAnswer((a) => ({ ...(a ?? {}), lists }))}
        watchlist={
          offer
            ? {
                // Optimistic: the tick follows the tap while it saves.
                on: wl.busy ? !wl.onWatchlist : wl.onWatchlist,
                busy: wl.busy,
                error: wl.error,
                toggle: () => void wl.toggle(),
                suggested: mode === "confirm",
              }
            : undefined
        }
        onClose={() => setOpen(false)}
      />,
      document.body,
    );

  const label = onWatchlist
    ? onLists > 0
      ? `On your watchlist and ${listsLabel}`
      : "On your watchlist"
    : onLists > 0
      ? `On ${listsLabel}`
      : offer || preview
        ? "Add to watchlist or a list"
        : "Add to a list";

  return (
    <>
      <button
        type="button"
        onClick={() => void openPicker()}
        aria-label={label}
        aria-haspopup="dialog"
        className={button}
        data-list-control="single"
        data-list-button={onWatchlist ? (onLists > 0 ? "both" : "watchlist") : onLists > 0 ? "lists" : "none"}
      >
        <ListMarkIcon design={glyph} saved={onWatchlist} listed={onLists > 0} size={22} className="block" />
      </button>
      {sheet}
    </>
  );
}
