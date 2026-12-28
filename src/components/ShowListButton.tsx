"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ShowListState } from "@/lib/atproto/records";
import type { ListMembership } from "@/lib/lists";
import { useWatchlist } from "@/components/WatchlistButton";
import { ListSheet, type ListsAnswer } from "@/components/AddToList";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { ListAddIcon } from "@/components/ui/icons/ListAddIcon";
import { ListCheckIcon } from "@/components/ui/icons/ListCheckIcon";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";

/** Where the show is, as the control shows it (also a preview's stand-in). */
export type ListPlacement = "none" | "watchlist" | "custom" | "both";

/**
 * The show page's list control ("hero" header), after the heart and Log,
 * in the same family as they are: 22px outline glyphs at the heart's stroke
 * (1.6), grey-500, a 44px tap area pulled back in, a dim on press. Two
 * variants (SHOW_LIST_BUTTON in the show page):
 *
 * "single": one button that opens the list picker (AddToList's sheet) with
 * Watchlist as its first row. Its glyph: an outline bookmark (on nothing),
 * a filled bookmark (on the watchlist; with a small tick when also on a
 * custom list), the list glyph ticked (custom lists only). `mode` "auto":
 * on a show that is on nothing at all (no shelf, no custom list), opening
 * the picker puts it on the watchlist at once, ticked; "confirm": the
 * Watchlist row is only lit as the suggestion.
 *
 * "combo": the bookmark and the list glyph side by side as one unit: the
 * bookmark toggles the watchlist with a tap (outline / filled; no sheet),
 * the list glyph opens the picker of custom lists (plus, or ticked when on
 * one or more).
 *
 * `watchlist` null (a fully watched show, as WatchlistButton): no watchlist
 * offer anywhere; only the list glyph. The account's lists are read once
 * after the page loads (GET /api/lists?tmdbId=), for the glyph and so the
 * picker opens without waiting. `preview` (preview builds only) fakes the
 * placement for display: nothing is read or written and taps do nothing.
 */
export default function ShowListButton({
  tmdbId,
  title,
  watchlist,
  variant = "single",
  mode = "auto",
  preview,
}: {
  tmdbId: number;
  title: string;
  watchlist: ShowListState | null;
  variant?: "single" | "combo";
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
    if (variant !== "single" || mode !== "auto" || !offer || wl.state !== "none" || wl.busy) return;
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
  const listGlyph = onLists > 0 ? <ListCheckIcon size={22} className="block" /> : <ListAddIcon size={22} className="block" />;

  const sheet =
    open &&
    createPortal(
      <ListSheet
        tmdbId={tmdbId}
        title={title}
        preloaded={answer}
        onLists={(lists: ListMembership[]) => setAnswer((a) => ({ ...(a ?? {}), lists }))}
        watchlist={
          variant === "single" && offer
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

  if (variant === "combo") {
    // The bookmark follows the tap at once (optimistic while it saves).
    const ribbonOn = preview ? onWatchlist : wl.busy ? !wl.onWatchlist : wl.onWatchlist;
    return (
      <span className="flex shrink-0 items-center gap-3" data-list-control="combo">
        {(offer || preview) && (
          <button
            type="button"
            onClick={() => !preview && void wl.toggle()}
            disabled={wl.busy}
            aria-pressed={ribbonOn}
            aria-label={ribbonOn ? "On your watchlist. Remove" : "Add to watchlist"}
            className={button}
            data-list-button={ribbonOn ? "watchlist" : "none"}
          >
            <BookmarkIcon filled={ribbonOn} strokeWidth={ribbonOn ? 1.2 : 1.6} size={22} className="block" />
          </button>
        )}
        <button
          type="button"
          onClick={() => void openPicker()}
          aria-label={onLists > 0 ? `On ${listsLabel}. Change` : "Add to a list"}
          aria-haspopup="dialog"
          className={button}
          data-lists-button={onLists > 0 ? "lists" : "none"}
        >
          {listGlyph}
        </button>
        {wl.error && <span className="sr-only">{wl.error}</span>}
        {sheet}
      </span>
    );
  }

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
        className={`relative ${button}`}
        data-list-control="single"
        data-list-button={onWatchlist ? (onLists > 0 ? "both" : "watchlist") : onLists > 0 ? "lists" : "none"}
      >
        {onWatchlist ? (
          <>
            <BookmarkIcon filled strokeWidth={1.2} size={22} className="block" />
            {onLists > 0 && (
              // Also on a custom list: a small tick at the ribbon's foot.
              <span className="absolute bottom-[7px] right-[5px] flex h-[13px] w-[13px] items-center justify-center rounded-full bg-background">
                <CheckIcon strokeWidth={3} className="h-[10px] w-[10px]" />
              </span>
            )}
          </>
        ) : onLists > 0 ? (
          <ListCheckIcon size={22} className="block" />
        ) : offer || preview ? (
          <BookmarkIcon strokeWidth={1.6} size={22} className="block" />
        ) : (
          <ListAddIcon size={22} className="block" />
        )}
      </button>
      {sheet}
    </>
  );
}
