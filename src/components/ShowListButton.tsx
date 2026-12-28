"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ShowListState } from "@/lib/atproto/records";
import type { ListMembership } from "@/lib/lists";
import { useWatchlist } from "@/components/WatchlistButton";
import { ListSheet, type ListsAnswer } from "@/components/AddToList";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { ListAddIcon } from "@/components/ui/icons/ListAddIcon";

/**
 * The show page's one list button ("hero" header), in place of the
 * Watchlist pill and the add-to-list icon: it opens the list picker
 * (AddToList's sheet) with Watchlist as its first row.
 *
 * `mode` "auto" (the default): on a show that is on nothing (no shelf, no
 * custom list), opening the picker puts it on the watchlist at once and
 * shows that row ticked: one tap watchlists it, and unticking it right
 * there undoes it. On a show already on something, it just opens with the
 * current ticks. "confirm": it never writes on open; the Watchlist row is
 * lit as the suggestion until tapped.
 *
 * The icon says where the show is: a filled bookmark on the watchlist; the
 * list glyph in white with a count on custom lists only; an outline
 * bookmark (grey) on nothing. `watchlist` null (a fully watched show, as
 * WatchlistButton): no Watchlist row; the button is the list glyph and only
 * offers custom lists. The account's lists are read once after the page
 * loads (GET /api/lists?tmdbId=), so the count shows and the picker opens
 * without waiting.
 */
export default function ShowListButton({
  tmdbId,
  title,
  watchlist,
  mode = "auto",
}: {
  tmdbId: number;
  title: string;
  watchlist: ShowListState | null;
  mode?: "auto" | "confirm";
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
  }, [tmdbId]);

  const onLists = answer?.lists.filter((l) => l.has).length ?? 0;

  async function openPicker() {
    setOpen(true);
    // On nothing at all: straight onto the watchlist (the shelf says "none":
    // not watching, watched or watchlisted; and no custom list).
    if (mode !== "auto" || !offer || wl.state !== "none" || wl.busy) return;
    try {
      const a = answer ?? (await loadLists());
      if (!a.lists.some((l) => l.has)) void wl.toggle();
    } catch {
      // Lists unknown: don't guess; the picker is open to choose.
    }
  }

  const label =
    offer && wl.onWatchlist
      ? onLists > 0
        ? `On your watchlist and ${onLists} ${onLists === 1 ? "list" : "lists"}`
        : "On your watchlist"
      : onLists > 0
        ? `On ${onLists} ${onLists === 1 ? "list" : "lists"}`
        : offer
          ? "Add to watchlist or a list"
          : "Add to a list";

  return (
    <>
      <button
        type="button"
        onClick={() => void openPicker()}
        aria-label={label}
        aria-haspopup="dialog"
        className="-m-[11px] flex shrink-0 items-center gap-1 p-[11px] text-gray-300 transition-colors hover:text-white active:opacity-70"
        data-list-button={offer && wl.onWatchlist ? "watchlist" : onLists > 0 ? "lists" : "none"}
      >
        {offer && wl.onWatchlist ? (
          <BookmarkIcon filled className="h-[22px] w-[22px] text-white" />
        ) : onLists > 0 ? (
          <>
            <ListAddIcon size={22} className="text-white" />
            <span className="text-sm font-semibold tabular-nums text-white">{onLists}</span>
          </>
        ) : offer ? (
          <BookmarkIcon className="h-[22px] w-[22px]" />
        ) : (
          <ListAddIcon size={22} />
        )}
      </button>
      {open &&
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
        )}
    </>
  );
}
