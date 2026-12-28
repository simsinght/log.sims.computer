"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Sheet, SheetClose, SheetHandle } from "@/components/ui/Sheet";
import { showToast } from "@/components/Toaster";
import { NameField } from "@/components/ListViews";
import type { ListMembership } from "@/lib/lists";
import { CheckIcon } from "@/components/ui/icons/CheckIcon";
import { HomeLabel, ListGrantLine, ListVisibilityPicker, NO_HOMES, type Homes, type ListHome } from "@/components/ListVisibility";
import { ListAddIcon } from "@/components/ui/icons/ListAddIcon";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import { apiError, apiFetch } from "@/lib/client/apiFetch";

/**
 * The show page's "add to list": an icon beside the heart opening a bottom
 * sheet of the account's custom lists, a tick on each the show is on. A tap
 * toggles that list (optimistic; a failure flips it back with a toast).
 * "New list" at the end makes one with the show already on it. The lists are
 * read when the sheet opens, so the show page itself pays nothing.
 */
export default function AddToList({ tmdbId, title }: { tmdbId: number; title: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        onClick={() => setOpen(true)}
        aria-label="Add to a list"
        aria-haspopup="dialog"
        className="-m-[11px] p-[11px] text-gray-300 transition-colors hover:text-white"
      >
        <ListAddIcon size={22} />
      </button>
      {open && createPortal(<ListSheet tmdbId={tmdbId} title={title} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

/** What GET /api/lists?tmdbId= answers: each list and whether the show is on it. */
export type ListsAnswer = { lists: ListMembership[]; homes?: Homes };

/** The watchlist row at the top of the picker (the show page's list button). */
export interface WatchlistRow {
  on: boolean;
  busy: boolean;
  error: string | null;
  toggle: () => void;
  /** Marked as the suggestion (lit row), nothing written yet. */
  suggested?: boolean;
}

/**
 * The list picker sheet itself (AddToList's; the show page's list button,
 * ShowListButton, adds a Watchlist row at the top and passes the lists it
 * already read). Portal it to <body>.
 */
export function ListSheet({
  tmdbId,
  title,
  onClose,
  watchlist,
  preloaded,
  onLists,
}: {
  tmdbId: number;
  title: string;
  onClose: () => void;
  watchlist?: WatchlistRow;
  /** The lists already read: shown at once, no request. */
  preloaded?: ListsAnswer | null;
  /** Called with the lists whenever their ticks change (and once loaded). */
  onLists?: (lists: ListMembership[]) => void;
}) {
  const router = useRouter();
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  // What was already read when the sheet opened (later changes are the sheet's own).
  const [initial] = useState(preloaded ?? null);
  const [lists, setLists] = useState<ListMembership[] | null>(initial?.lists ?? null);
  const [loadError, setLoadError] = useState(false);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [homes, setHomes] = useState<Homes>(initial?.homes ?? NO_HOMES);
  const [visibility, setVisibility] = useState<ListHome>("public");
  const changed = useRef(false);

  const onListsRef = useRef(onLists);
  useEffect(() => {
    onListsRef.current = onLists;
  });
  useEffect(() => {
    if (lists) onListsRef.current?.(lists);
  }, [lists]);

  useEffect(() => {
    if (initial) return;
    let live = true;
    fetch(`/api/lists?tmdbId=${tmdbId}`)
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const body = (await res.json()) as { lists: ListMembership[]; homes?: Homes };
        if (live) {
          setLists(body.lists);
          if (body.homes) setHomes(body.homes);
        }
      })
      .catch(() => live && setLoadError(true));
    return () => {
      live = false;
    };
  }, [tmdbId, initial]);

  const close = useCallback(() => {
    // Drop cached pages (profile, /lists) that predate the change.
    if (changed.current) router.refresh();
    onClose();
  }, [onClose, router]);

  async function toggle(list: ListMembership) {
    if (pending.has(list.rkey)) return;
    const next = !list.has;
    const flip = (has: boolean) =>
      setLists((ls) =>
        ls?.map((l) => (l.rkey === list.rkey ? { ...l, has, count: l.count + (has ? 1 : -1) } : l)) ?? ls,
      );
    flip(next);
    setPending((p) => new Set(p).add(list.rkey));
    try {
      const res = next
        ? await apiFetch(`/api/lists/${list.rkey}/items`, { method: "POST", json: { tmdbId, title } })
        : await apiFetch(`/api/lists/${list.rkey}/items?tmdbId=${tmdbId}`, { method: "DELETE" });
      if (!res.ok) throw await apiError(res, next ? "Couldn't add it" : "Couldn't remove it");
      changed.current = true;
    } catch (err) {
      flip(!next);
      showToast(err instanceof Error ? err.message : "Couldn't change the list", "warning");
    } finally {
      setPending((p) => {
        const out = new Set(p);
        out.delete(list.rkey);
        return out;
      });
    }
  }

  async function create(name: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch("/api/lists", { method: "POST", json: { name, tmdbId, title, visibility } });
      if (!res.ok) throw await apiError(res, "Couldn't make the list");
      const body = (await res.json()) as { list: { rkey: string; name: string; home?: ListHome } };
      changed.current = true;
      setVisibility("public");
      setLists((ls) =>
        [...(ls ?? []), { rkey: body.list.rkey, name: body.list.name, count: 1, has: true, home: body.list.home }].sort((a, b) =>
          a.name.localeCompare(b.name, "en-US", { sensitivity: "base" }),
        ),
      );
      setCreating(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't make the list");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet onClose={close} panelRef={panelRef} maxHeight="max-h-[80dvh]" labelledBy={headingId}>
      <div className="shrink-0">
        <SheetHandle />
        <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-4 sm:pt-6">
          <div id={headingId} className="min-w-0">
            <h2 className="text-lg font-semibold leading-tight">Add to list</h2>
            <p className="mt-1 truncate text-sm text-gray-400">{title}</p>
          </div>
          <SheetClose onClick={close} />
        </div>
      </div>

      <div className="sheet-pad-bottom min-h-0 flex-1 overflow-y-auto overscroll-contain px-5">
        {watchlist && (
          <button
            onClick={watchlist.toggle}
            disabled={watchlist.busy}
            aria-pressed={watchlist.on}
            className={`flex min-h-12 w-full items-center gap-3 border-b border-white/5 py-2 text-left transition-colors ${
              watchlist.suggested && !watchlist.on ? "-mx-2 w-[calc(100%+1rem)] rounded-lg bg-white/[0.06] px-2" : ""
            }`}
            data-watchlist-row
          >
            <BookmarkIcon filled={watchlist.on} className="h-5 w-5 shrink-0 text-gray-300" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] text-gray-100">Watchlist</span>
              {watchlist.error && <span className="block text-xs text-red-300">{watchlist.error}</span>}
            </span>
            <span className={`shrink-0 ${watchlist.on ? "text-white" : "text-transparent"}`}>
              <CheckIcon strokeWidth={2.2} className="h-5 w-5" />
            </span>
          </button>
        )}
        {lists === null && !loadError && <p className="py-3 text-sm text-gray-500">Loading…</p>}
        {loadError && <p className="py-3 text-sm text-red-300">Couldn&apos;t load your lists.</p>}
        {lists && lists.length > 0 && (
          <ul className="divide-y divide-white/5">
            {lists.map((l) => (
              <li key={l.rkey}>
                <button
                  onClick={() => void toggle(l)}
                  aria-pressed={l.has}
                  className="flex min-h-12 w-full items-center gap-3 py-2 text-left"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] text-gray-100">{l.name}</span>
                    <span className="block text-xs text-gray-500">
                      {l.count} {l.count === 1 ? "show" : "shows"}
                      <HomeLabel home={l.home} />
                    </span>
                  </span>
                  <span className={`shrink-0 ${l.has ? "text-white" : "text-transparent"}`}>
                    <CheckIcon strokeWidth={2.2} className="h-5 w-5" />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {lists && (
          <div className={lists.length > 0 ? "border-t border-white/5 pt-2" : "pt-1"}>
            {creating ? (
              <div className="py-1">
                <NameField action="Create" busy={busy} onSubmit={create} onCancel={() => setCreating(false)} />
                <ListVisibilityPicker value={visibility} onChange={setVisibility} homes={homes} disabled={busy} className="-ml-2" />
                <ListGrantLine value={visibility} homes={homes} />
                {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
              </div>
            ) : (
              <button
                onClick={() => setCreating(true)}
                className="flex min-h-12 w-full items-center text-left text-[15px] text-gray-300 transition-colors hover:text-white"
              >
                New list
              </button>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}
