"use client";

import { useEffect, useId, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { sectionHeading } from "@/components/ProfileRows";
import { formatWatchWhen, type WatchPrecision } from "@/lib/watchDate";
import {
  NoteVisibilityPicker,
  useNoteChoice,
  type NoteVisibility,
} from "@/components/NoteVisibility";

// The lexicon's limit on at.stim.tv.log#note (also enforced by
// PUT /api/log/note).
const MAX_NOTE = 300;


export interface NoteWatch {
  rkey: string;
  watchedAt: string;
  // Coarse date (src/lib/watchDate.ts): the meta line shows only what is known.
  watchedAtPrecision?: WatchPrecision;
  note?: string;
  // The note is kept in the account's private space (private notes).
  notePrivate?: boolean;
}

export interface NoteListItem extends NoteWatch {
  note: string;
  // "S2 · E4 — Title"
  label: string;
  href: string;
}

function graphemes(s: string): number {
  try {
    return Array.from(
      new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(s),
    ).length;
  } catch {
    return s.length;
  }
}

function formatDate(iso: string, precision?: WatchPrecision, timeZone?: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (timeZone) {
    // The server's first render: no local zone to place a coarse date in.
    if (precision === "year" || precision === "month") return "";
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone });
  }
  return formatWatchWhen({ watchedAt: iso, watchedAtPrecision: precision }, (x) =>
    x.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
  );
}

// The watch date, in the viewer's timezone once mounted. The server can't know
// it, so the first (hydrated) render is UTC and swaps after mount; the two only
// differ for a watch logged late in the evening. A coarse date ("Mar 2019",
// "2019") shows only what is known.
function WatchDate({ iso, precision }: { iso: string; precision?: WatchPrecision }) {
  const [text, setText] = useState(() => formatDate(iso, precision, "UTC"));
  useEffect(() => setText(formatDate(iso, precision)), [iso, precision]);
  if (!text) return null;
  return <time dateTime={iso}>{text}</time>;
}

function PencilIcon({ className }: { className: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

interface SavedNote {
  note: string | null;
  notePrivate: boolean;
}

async function saveNote(
  rkey: string,
  note: string,
  visibility: NoteVisibility | null,
): Promise<SavedNote> {
  const res = await fetch("/api/log/note", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      rkey,
      note,
      ...(visibility ? { noteVisibility: visibility } : {}),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    note?: string | null;
    notePrivate?: boolean;
    error?: string;
  };
  if (!res.ok) throw new Error(data.error || "Couldn't save the note.");
  return { note: data.note ?? null, notePrivate: data.notePrivate === true };
}

/**
 * The note text field with Save / Cancel (and Delete for an existing note),
 * flat on the page: an underlined field, no panel. Saving an empty field
 * clears the note. When this session may choose (useNoteChoice), a Public /
 * Private line under the field: the note's own home for an existing note,
 * the Settings default for a new one; saving with the other moves it.
 */
function NoteEditor({
  rkey,
  initial,
  initialPrivate,
  ariaLabel,
  onDone,
  onCancel,
}: {
  rkey: string;
  initial: string;
  // Where the existing note is kept (ignored when there is none).
  initialPrivate?: boolean;
  ariaLabel: string;
  onDone: (saved: SavedNote) => void;
  onCancel: () => void;
}) {
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const noteDefault = useNoteChoice();
  const home: NoteVisibility | null = initial.trim()
    ? initialPrivate
      ? "private"
      : "public"
    : null;
  const [picked, setPicked] = useState<NoteVisibility | null>(null);
  const visibility = noteDefault ? (picked ?? home ?? noteDefault) : null;
  const count = graphemes(value.trim());
  const tooLong = count > MAX_NOTE;
  const unchanged =
    value.trim() === initial.trim() &&
    (!visibility || !value.trim() || visibility === home);

  async function submit(next: string, kind: "save" | "delete") {
    setSaving(kind);
    setError(null);
    try {
      onDone(await saveNote(rkey, next, visibility));
      // The note shows on the episode, season and show pages: drop cached
      // copies of them (the watch index is write-through, so this re-render
      // already carries the new text).
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the note.");
      setSaving(null);
    }
  }

  return (
    <div>
      <textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !saving) onCancel();
        }}
        aria-label={ariaLabel}
        rows={4}
        autoFocus
        placeholder="What did you think?"
        className="block w-full resize-y border-0 border-b border-gray-700 bg-transparent px-0 py-1 text-base leading-relaxed text-gray-100 placeholder-gray-600 outline-none focus:border-gray-400"
      />
      {error && (
        <p role="alert" className="mt-2 text-sm text-red-300">
          {error}
        </p>
      )}
      {visibility && (
        <div className="flex items-center justify-between gap-3">
          <NoteVisibilityPicker
            value={visibility}
            onChange={setPicked}
            disabled={saving !== null}
            className="-ml-2"
          />
          <span
            className={`text-xs tabular-nums ${tooLong ? "text-red-300" : "text-gray-600"}`}
          >
            {count}/{MAX_NOTE}
          </span>
        </div>
      )}
      <div className="flex items-center gap-1">
        {initial && (
          <button
            type="button"
            onClick={() => submit("", "delete")}
            disabled={saving !== null}
            className="-ml-2 min-h-11 px-2 text-sm text-red-300/80 transition-colors hover:text-red-200 disabled:opacity-50"
          >
            {saving === "delete" ? "Deleting…" : "Delete note"}
          </button>
        )}
        <span
          className={`flex-1 text-right text-xs tabular-nums ${tooLong ? "text-red-300" : "text-gray-600"}`}
        >
          {/* With the Public / Private line the count sits on it. */}
          {!visibility && `${count}/${MAX_NOTE}`}
        </span>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving !== null}
          className="ml-2 min-h-11 px-2 text-sm text-gray-400 transition-colors hover:text-white disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => submit(value, "save")}
          disabled={saving !== null || tooLong || unchanged}
          className="-mr-2 min-h-11 px-2 text-sm font-semibold text-white transition-colors hover:text-gray-200 disabled:text-gray-600"
        >
          {saving === "save" ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}

/**
 * One note as a flat list row: a muted meta line, then the text with its
 * line breaks. When `editable` (the viewer's own note — the only kind shown
 * today), the text is a button that turns into the editor in place; anything
 * interactive in `meta` (the episode link) stays a sibling, never nested.
 */
function NoteRow({
  rkey,
  note,
  notePrivate,
  meta,
  editLabel,
  editable,
  onChange,
}: {
  rkey: string;
  note: string;
  notePrivate?: boolean;
  meta: React.ReactNode;
  editLabel: string;
  editable: boolean;
  onChange: (saved: SavedNote) => void;
}) {
  const [editing, setEditing] = useState(false);
  const textId = useId();
  const text = (
    <span
      id={textId}
      className="block whitespace-pre-wrap break-words text-sm leading-relaxed text-gray-300"
    >
      {note}
    </span>
  );
  return (
    <li className="pb-3">
      {meta}
      {editing ? (
        <NoteEditor
          rkey={rkey}
          initial={note}
          initialPrivate={notePrivate}
          ariaLabel={editLabel}
          onCancel={() => setEditing(false)}
          onDone={(next) => {
            setEditing(false);
            onChange(next);
          }}
        />
      ) : editable ? (
        <button
          type="button"
          onClick={() => setEditing(true)}
          aria-label={editLabel}
          aria-describedby={textId}
          className="block w-full rounded-sm text-left transition-opacity active:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        >
          {text}
        </button>
      ) : (
        text
      )}
    </li>
  );
}

const metaLine = "block pb-1 pt-3 text-xs text-gray-500";

// A small grey word after the date for a note kept in the private space.
function PrivateMark({ show }: { show?: boolean }) {
  if (!show) return null;
  return (
    <>
      <span className="text-gray-600"> · </span>
      <span className="text-gray-600">Private</span>
    </>
  );
}

/** The "Notes" heading and the hairline-divided rows under it. */
function NotesList({
  className,
  children,
}: {
  className: string;
  children: React.ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={className}>
      <h2 id={headingId} className={`mb-1 ${sectionHeading}`}>
        Notes
      </h2>
      <ul className="divide-y divide-gray-800/70">{children}</ul>
    </section>
  );
}

/**
 * The episode page's note(s): one row per watch of this episode that has a
 * note (oldest first — a rewatch adds its own), dated. With watches but no
 * note yet, an "Add a note" button writes one onto the most recent watch.
 */
export function EpisodeNotes({
  label,
  watches: initial,
}: {
  // "S2E4", for accessible names.
  label: string;
  watches: NoteWatch[];
}) {
  const [watches, setWatches] = useState(initial);
  const [adding, setAdding] = useState(false);
  // Asked now so the editor opens with its Public / Private line in place.
  useNoteChoice();
  const withNotes = watches.filter((w) => w.note);
  const latest = watches.reduce<NoteWatch | null>(
    (best, w) => (!best || w.watchedAt > best.watchedAt ? w : best),
    null,
  );
  const update = (rkey: string, saved: SavedNote) =>
    setWatches((ws) =>
      ws.map((w) =>
        w.rkey === rkey
          ? { ...w, note: saved.note ?? undefined, notePrivate: saved.notePrivate }
          : w,
      ),
    );

  if (watches.length === 0) return null;

  if (withNotes.length === 0) {
    if (!latest) return null;
    return adding ? (
      <div className="mt-4">
        <NoteEditor
          rkey={latest.rkey}
          initial=""
          ariaLabel={`Note for ${label}`}
          onCancel={() => setAdding(false)}
          onDone={(next) => {
            setAdding(false);
            update(latest.rkey, next);
          }}
        />
      </div>
    ) : (
      <button
        type="button"
        onClick={() => setAdding(true)}
        className="-ml-3 mt-2 flex min-h-11 items-center gap-1.5 px-3 text-sm font-medium text-gray-400 transition-colors hover:text-white"
      >
        <PencilIcon className="h-3.5 w-3.5" />
        Add a note
      </button>
    );
  }

  return (
    <NotesList className="mt-8">
      {withNotes.map((w) => (
        <NoteRow
          key={w.rkey}
          rkey={w.rkey}
          note={w.note as string}
          notePrivate={w.notePrivate}
          editable
          editLabel={`Edit note for ${label}`}
          meta={
            <div className={metaLine}>
              {w.watchedAt ? (
                <WatchDate iso={w.watchedAt} precision={w.watchedAtPrecision} />
              ) : (
                "\u00a0"
              )}
              <PrivateMark show={w.notePrivate} />
            </div>
          }
          onChange={(note) => update(w.rkey, note)}
        />
      ))}
    </NotesList>
  );
}

/**
 * The "Notes" section at the bottom of the show and season pages: every note
 * the user wrote on the show's (or season's) episodes, in episode order, each
 * headed by a link to its episode and editable in place. Renders nothing when
 * there are none (or the last one is deleted).
 */
export function NotesSection({ items: initial }: { items: NoteListItem[] }) {
  const [items, setItems] = useState(initial);
  // Asked now so the editor opens with its Public / Private line in place.
  useNoteChoice();
  if (items.length === 0) return null;

  return (
    <NotesList className="mt-8">
      {items.map((item) => (
        <NoteRow
          key={item.rkey}
          rkey={item.rkey}
          note={item.note}
          notePrivate={item.notePrivate}
          editable
          editLabel={`Edit note for ${item.label}`}
          meta={
            // Label and date together are the link.
            <Link
              href={item.href}
              prefetch={false}
              className={`${metaLine} flex gap-1.5 transition-colors hover:text-gray-300`}
            >
              <span className="min-w-0 truncate">{item.label}</span>
              {item.watchedAt && (
                <>
                  <span className="text-gray-600">·</span>
                  <span className="shrink-0">
                    <WatchDate iso={item.watchedAt} precision={item.watchedAtPrecision} />
                  </span>
                </>
              )}
              {item.notePrivate && (
                <>
                  <span className="text-gray-600">·</span>
                  <span className="shrink-0 text-gray-600">Private</span>
                </>
              )}
            </Link>
          }
          onChange={({ note, notePrivate }) =>
            setItems((list) =>
              note
                ? list.map((i) =>
                    i.rkey === item.rkey ? { ...i, note, notePrivate } : i,
                  )
                : list.filter((i) => i.rkey !== item.rkey),
            )
          }
        />
      ))}
    </NotesList>
  );
}
