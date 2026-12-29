"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ShowListState } from "@/lib/atproto/records";
import type { ListMembership } from "@/lib/lists";
import { useWatchlist } from "@/components/WatchlistButton";
import { ListSheet, type ListsAnswer } from "@/components/AddToList";
import { ListMarkIcon } from "@/components/ui/icons/ListMarkIcon";

/**
 * The show page's list control ("hero" header), after the heart and Log,
 * in their family (stroke 1.6, grey-500, a 44px tap area pulled back in, a
 * dim on press): one button, one glyph (ListMarkIcon: the bookmark and the
 * add-to-list glyph side by side). The bookmark fills on the watchlist; the
 * plus becomes a tick on a custom list.
 *
 * A tap opens the list picker (AddToList's sheet) with Watchlist as its
 * first row. On a show that is on nothing at all (no shelf, no custom
 * list), opening the picker puts it on the watchlist at once, ticked: one
 * tap watchlists it, and unticking it right there undoes it.
 *
 * `watchlist` null (a fully watched show, as WatchlistButton): no Watchlist
 * row; the picker offers custom lists only. The account's lists are read
 * once after the page loads (GET /api/lists?tmdbId=), for the glyph and so
 * the picker opens without waiting.
 */
export default function ShowListButton({
  tmdbId,
  title,
  watchlist,
}: {
  tmdbId: number;
  title: string;
  watchlist: ShowListState | null;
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
  const onWatchlist = offer && wl.onWatchlist;

  async function openPicker() {
    setOpen(true);
    // On nothing at all: straight onto the watchlist (the shelf says "none":
    // not watching, watched or watchlisted; and no custom list).
    if (!offer || wl.state !== "none" || wl.busy) return;
    try {
      const a = answer ?? (await loadLists());
      if (!a.lists.some((l) => l.has)) void wl.toggle();
    } catch {
      // Lists unknown: don't guess; the picker is open to choose.
    }
  }

  const listsLabel = `${onLists} ${onLists === 1 ? "list" : "lists"}`;
  const label = onWatchlist
    ? onLists > 0
      ? `On your watchlist and ${listsLabel}`
      : "On your watchlist"
    : onLists > 0
      ? `On ${listsLabel}`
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
        className="-m-[11px] shrink-0 p-[11px] text-gray-500 transition-colors hover:text-gray-300 active:opacity-70 disabled:opacity-50"
        data-list-button={onWatchlist ? (onLists > 0 ? "both" : "watchlist") : onLists > 0 ? "lists" : "none"}
      >
        <ListMarkIcon saved={onWatchlist} listed={onLists > 0} className="block" />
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
