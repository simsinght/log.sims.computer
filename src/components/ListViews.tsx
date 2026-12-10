"use client";

import { useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CustomListDetail, ListShow } from "@/lib/lists";
import { LIST_NAME_MAX } from "@/lib/lists";
import { listsHref, showHref } from "@/lib/routes";
import { showToast } from "@/components/Toaster";
import { countLabel } from "@/components/ListTile";
import {
  HomeLabel,
  ListGrantLine,
  ListVisibilityPicker,
  ListVisibilityRow,
  NO_HOMES,
  type Homes,
  type ListHome,
} from "@/components/ListVisibility";

// House style (Settings): plain text controls at least 44px tall.
const buttonBase = "inline-flex min-h-11 items-center text-sm transition-colors disabled:opacity-50";
const textButton = `${buttonBase} text-gray-400 hover:text-white`;
const strongButton = `${buttonBase} font-semibold text-white disabled:text-gray-600`;
const fieldClass =
  "min-w-0 flex-1 rounded-md bg-[#161616] px-3 py-2 text-base text-white outline-none ring-1 ring-gray-800 placeholder:text-gray-600 focus:ring-gray-500";

async function errorOf(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? fallback;
}

/**
 * A one-line name field with its action: "New list" on /lists (and in the
 * add-to-list sheet), the rename field on a list page. Enter submits.
 */
export function NameField({
  initial = "",
  action,
  busy,
  onSubmit,
  onCancel,
  autoFocus = true,
}: {
  initial?: string;
  action: string;
  busy: boolean;
  onSubmit: (name: string) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}) {
  const [name, setName] = useState(initial);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim()) onSubmit(name);
  }
  return (
    <form onSubmit={submit} className="flex items-center gap-3">
      <input
        value={name}
        onChange={(e) => setName(e.target.value)}
        maxLength={LIST_NAME_MAX}
        placeholder="List name"
        aria-label="List name"
        autoFocus={autoFocus}
        enterKeyHint="done"
        className={fieldClass}
      />
      <button type="submit" disabled={busy || !name.trim()} className={strongButton}>
        {action}
      </button>
      {onCancel && (
        <button type="button" onClick={onCancel} className={textButton}>
          Cancel
        </button>
      )}
    </form>
  );
}

/** /lists: "New list", inline, with who can see it. The tiles are drawn by the page. */
export function NewList({ homes = NO_HOMES }: { homes?: Homes }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<ListHome>("public");

  async function create(name: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/lists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, visibility }),
      });
      if (!res.ok) throw new Error(await errorOf(res, "Couldn't make the list"));
      setOpen(false);
      setVisibility("public");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't make the list");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className={textButton}>
        New list
      </button>
    );
  }
  return (
    <div className="w-full">
      <NameField action="Create" busy={busy} onSubmit={create} onCancel={() => setOpen(false)} />
      <ListVisibilityPicker value={visibility} onChange={setVisibility} homes={homes} disabled={busy} className="-ml-2" />
      <ListGrantLine value={visibility} homes={homes} />
      {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
    </div>
  );
}

function Card({
  show,
  editing,
  onRemove,
  priority,
}: {
  show: ListShow;
  editing: boolean;
  onRemove: (show: ListShow) => void;
  priority: boolean;
}) {
  return (
    <div className="relative">
      <Link href={showHref(show.tmdbId)} prefetch={false} className="block">
        <div className="relative aspect-[2/3] w-full overflow-hidden rounded-md bg-[#1c1c1c]">
          {show.posterUrl ? (
            <Image
              src={show.posterUrl}
              alt=""
              fill
              sizes="(max-width: 640px) 33vw, 160px"
              {...(priority ? { priority: true } : { loading: "lazy" as const })}
              className={`object-cover transition-opacity ${editing ? "opacity-60" : ""}`}
            />
          ) : (
            <span className="flex h-full items-center justify-center p-2 text-center text-xs text-gray-500">
              No poster
            </span>
          )}
        </div>
        <p className="mt-2 truncate text-sm leading-5" title={show.title}>
          {show.title}
        </p>
        {show.year && <p className="text-xs leading-4 text-gray-500">{show.year}</p>}
      </Link>
      {editing && (
        <button
          onClick={() => onRemove(show)}
          aria-label={`Remove ${show.title} from this list`}
          className="absolute right-0 top-0 flex h-11 w-11 items-start justify-end p-1.5 text-white"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="h-5 w-5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]"
            aria-hidden="true"
          >
            <path d="M18 6 6 18M6 6l12 12" />
          </svg>
        </button>
      )}
    </div>
  );
}

/**
 * One custom list: its name and count, the shows as a poster grid. "Edit" (top
 * right, quiet) turns on renaming, a remove mark on each poster, and "Delete
 * list" at the end; "Done" turns them off again.
 */
export function ListView({
  list: initial,
  homes = NO_HOMES,
  readOnly = false,
}: {
  list: CustomListDetail;
  // What this sign-in may do with Friends / Private (the owner's page).
  homes?: Homes;
  // Someone else's list (/profile/<handle>/lists/<rkey>): no Edit.
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState(initial.name);
  // The name field while editing; "Done" (or Enter) saves it when changed.
  const [draft, setDraft] = useState(initial.name);
  const [shows, setShows] = useState<ListShow[]>(initial.shows);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [home, setHome] = useState<ListHome>(initial.home ?? "public");
  const base = `/api/lists/${initial.rkey}`;

  async function done(e?: FormEvent) {
    e?.preventDefault();
    const next = draft.replace(/\s+/g, " ").trim();
    if (!next || next === name) {
      setDraft(name);
      setEditing(false);
      setConfirmDelete(false);
      setError(null);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(base, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: next }),
      });
      if (!res.ok) throw new Error(await errorOf(res, "Couldn't rename the list"));
      const body = (await res.json()) as { name: string };
      setName(body.name);
      setDraft(body.name);
      setEditing(false);
      setConfirmDelete(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't rename the list");
    } finally {
      setBusy(false);
    }
  }

  async function remove(show: ListShow) {
    const before = shows;
    setShows((s) => s.filter((x) => x.tmdbId !== show.tmdbId));
    try {
      const res = await fetch(`${base}/items?tmdbId=${show.tmdbId}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await errorOf(res, "Couldn't remove it"));
      router.refresh();
    } catch (err) {
      setShows(before);
      showToast(err instanceof Error ? err.message : "Couldn't remove it", "warning");
    }
  }

  async function deleteList() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(base, { method: "DELETE" });
      if (!res.ok) throw new Error(await errorOf(res, "Couldn't delete the list"));
      router.replace(listsHref());
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete the list");
      setBusy(false);
      setConfirmDelete(false);
    }
  }

  return (
    <>
      <form onSubmit={(e) => void done(e)} className="mb-6 flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          {editing ? (
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              maxLength={LIST_NAME_MAX}
              aria-label="List name"
              enterKeyHint="done"
              className={`${fieldClass} w-full text-xl font-semibold`}
            />
          ) : (
            <h1 className="break-words text-3xl font-bold tracking-tight">{name}</h1>
          )}
          <p className="mt-1 text-sm text-gray-500">
            {countLabel(shows.length)}
            <HomeLabel home={home} />
          </p>
          {editing && <ListVisibilityRow rkey={initial.rkey} home={home} homes={homes} onMoved={setHome} />}
          {error && <p className="mt-1 text-xs text-red-300">{error}</p>}
        </div>
        {readOnly ? null : editing ? (
          // type="button" (Enter in the field submits the form): the Edit
          // button turns into this one in place, and a submit button there
          // would take Edit's own click as "Done".
          <button
            key="done"
            type="button"
            onClick={() => void done()}
            disabled={busy}
            className={`${strongButton} -mr-1 shrink-0 px-1`}
          >
            Done
          </button>
        ) : (
          <button
            key="edit"
            type="button"
            onClick={() => {
              setDraft(name);
              setEditing(true);
            }}
            className={`${textButton} -mr-1 shrink-0 px-1`}
          >
            Edit
          </button>
        )}
      </form>

      {shows.length === 0 ? (
        <p className="text-sm text-gray-500">No shows yet. Add them from a show page.</p>
      ) : (
        <div className="grid grid-cols-3 gap-x-4 gap-y-5 sm:grid-cols-4 md:grid-cols-5">
          {shows.map((show, i) => (
            <Card key={show.tmdbId} show={show} editing={editing} onRemove={remove} priority={i < 6} />
          ))}
        </div>
      )}

      {editing && (
        <button onClick={() => void deleteList()} disabled={busy} className={`${buttonBase} mt-8 text-red-300 hover:text-red-200`}>
          {confirmDelete ? "Tap again to delete this list" : "Delete list"}
        </button>
      )}
    </>
  );
}
