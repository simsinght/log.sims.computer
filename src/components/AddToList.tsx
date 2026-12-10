"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { useScrollLock } from "@/lib/useScrollLock";
import { showToast } from "@/components/Toaster";
import { NameField } from "@/components/ListViews";
import { HomeLabel, ListGrantLine, ListVisibilityPicker, NO_HOMES, type Homes, type ListHome } from "@/components/ListVisibility";
import type { ListMembership } from "@/lib/lists";

// The control: a list glyph with a small plus, outline only, the same quiet
// weight and size as the heart beside it.
function ListIcon({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6.5h12M4 11.5h12M4 16.5h7M17.5 14v6M14.5 17h6" />
    </svg>
  );
}

function Tick() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5" aria-hidden="true">
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? fallback;
}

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
        <ListIcon />
      </button>
      {open && createPortal(<ListSheet tmdbId={tmdbId} title={title} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function ListSheet({ tmdbId, title, onClose }: { tmdbId: number; title: string; onClose: () => void }) {
  const router = useRouter();
  const headingId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  useScrollLock(true, panelRef);
  const [lists, setLists] = useState<ListMembership[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [homes, setHomes] = useState<Homes>(NO_HOMES);
  const [visibility, setVisibility] = useState<ListHome>("public");
  const changed = useRef(false);

  useEffect(() => {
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
  }, [tmdbId]);

  const close = useCallback(() => {
    // Drop cached pages (profile, /lists) that predate the change.
    if (changed.current) router.refresh();
    onClose();
  }, [onClose, router]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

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
        ? await fetch(`/api/lists/${list.rkey}/items`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tmdbId, title }),
          })
        : await fetch(`/api/lists/${list.rkey}/items?tmdbId=${tmdbId}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await errorOf(res, next ? "Couldn't add it" : "Couldn't remove it"));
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
      const res = await fetch("/api/lists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, tmdbId, title, visibility }),
      });
      if (!res.ok) throw new Error(await errorOf(res, "Couldn't make the list"));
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
    <div
      className="tvlog-backdrop fixed inset-0 z-[100] flex items-end justify-center bg-black/60 sm:items-center sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <style>{sheetStyles}</style>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        className="tvlog-panel flex max-h-[80dvh] w-full flex-col overflow-hidden rounded-t-[30px] bg-[#161616] text-[#ededed] [-webkit-tap-highlight-color:transparent] sm:max-w-md sm:rounded-[28px]"
      >
        <div className="shrink-0">
          <div className="mx-auto mt-2 h-[5px] w-9 rounded-full bg-white/20 sm:hidden" />
          <div className="flex items-start justify-between gap-3 px-5 pb-2 pt-4 sm:pt-6">
            <div id={headingId} className="min-w-0">
              <h2 className="text-lg font-semibold leading-tight">Add to list</h2>
              <p className="mt-1 truncate text-sm text-gray-400">{title}</p>
            </div>
            <button
              onClick={close}
              className="-mr-2 -mt-2 flex h-11 w-11 shrink-0 items-center justify-center text-2xl leading-none text-gray-500 transition-colors hover:text-gray-300"
              aria-label="Close"
            >
              &times;
            </button>
          </div>
        </div>

        <div className="sheet-footer min-h-0 flex-1 overflow-y-auto overscroll-contain px-5">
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
                      <Tick />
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
      </div>
    </div>
  );
}

// LogDialog's sheet motion and safe-area footer, for this smaller sheet.
const sheetStyles = `
@keyframes tvlogBackdrop { from { opacity: 0 } to { opacity: 1 } }
@keyframes tvlogSheet { from { transform: translateY(100%) } to { transform: translateY(0) } }
@keyframes tvlogDialog { from { opacity: 0; transform: translateY(8px) scale(.98) } to { opacity: 1; transform: none } }
.tvlog-backdrop { animation: tvlogBackdrop .2s ease-out; }
.tvlog-panel { animation: tvlogSheet .32s cubic-bezier(.32,.72,0,1); }
.sheet-footer { padding-bottom: calc(env(safe-area-inset-bottom) + 16px); }
@media (min-width: 640px) {
  .tvlog-panel { animation: tvlogDialog .18s ease-out; }
  .sheet-footer { padding-bottom: 20px; }
}
@media (prefers-reduced-motion: reduce) {
  .tvlog-backdrop, .tvlog-panel { animation: none; }
}
`;
