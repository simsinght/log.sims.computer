"use client";

import { useEffect, useId, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { initials } from "@/lib/format";
import { formatWatchWhen, type WatchPrecision } from "@/lib/watchDate";
import {
  NoteGrantLine,
  NoteVisibilityPicker,
  startFriendsGrant,
  useNoteChoice,
  type NoteVisibility,
} from "@/components/NoteVisibility";
import { PencilIcon } from "@/components/ui/icons/PencilIcon";
import { sectionHeading } from "@/components/ui/headings";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import { noteHref } from "@/lib/routes";
import { tagLine } from "@/lib/tags";
import NoteText from "@/components/NoteText";
import { MAX_NOTE_GRAPHEMES } from "@/lib/watchEdit";

// The app's note limit, shared with the log sheet and the write routes.
const MAX_NOTE = MAX_NOTE_GRAPHEMES;


export interface NoteWatch {
  rkey: string;
  watchedAt: string;
  // Coarse date (src/lib/watchDate.ts): the meta line shows only what is known.
  watchedAtPrecision?: WatchPrecision;
  note?: string;
  // The note is kept in the account's private space (private notes).
  notePrivate?: boolean;
  // The note is kept in the account's friends space (friends-only).
  noteFriends?: boolean;
  // The log's tags (the viewer's own logs only; shown as one quiet line).
  tags?: string[];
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

function formatDate(iso: string, precision?: WatchPrecision, timeZone?: string, short = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  // `short`: no year for a date in the current one ("Dec 11"; "Dec 11, 2025").
  const yearOf = (x: Date) => (timeZone ? Number(x.toLocaleDateString("en-US", { year: "numeric", timeZone })) : x.getFullYear());
  const withYear = (x: Date) => !short || yearOf(x) !== yearOf(new Date());
  if (timeZone) {
    // The server's first render: no local zone to place a coarse date in.
    if (precision === "year" || precision === "month") return "";
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(withYear(d) ? { year: "numeric" } : {}), timeZone });
  }
  return formatWatchWhen({ watchedAt: iso, watchedAtPrecision: precision }, (x) =>
    x.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(withYear(x) ? { year: "numeric" } : {}) }),
  (x) => x.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(withYear(x) ? { year: "numeric" } : {}) }));
}

// The watch date, in the viewer's timezone once mounted. The server can't know
// it, so the first (hydrated) render is UTC and swaps after mount; the two only
// differ for a watch logged late in the evening. A coarse date ("Mar 2019",
// "2019") shows only what is known. `short` drops the current year (list rows
// where space is tight).
export function WatchDate({ iso, precision, short = false }: { iso: string; precision?: WatchPrecision; short?: boolean }) {
  const [text, setText] = useState(() => formatDate(iso, precision, "UTC", short));
  useEffect(() => setText(formatDate(iso, precision, undefined, short)), [iso, precision, short]);
  if (!text) return null;
  return <time dateTime={iso}>{text}</time>;
}

export interface SavedNote {
  note: string | null;
  notePrivate: boolean;
  noteFriends: boolean;
}

async function saveNote(
  rkey: string,
  note: string,
  visibility: NoteVisibility | null,
): Promise<SavedNote> {
  const res = await apiFetch("/api/log/note", {
    method: "PUT",
    json: {
      rkey,
      note,
      ...(visibility ? { noteVisibility: visibility } : {}),
    },
  });
  const data = await readJson<{
    note: string | null;
    notePrivate: boolean;
    noteFriends: boolean;
  }>(res);
  if (!res.ok) throw new Error(data.error || "Couldn't save the note.");
  return {
    note: data.note ?? null,
    notePrivate: data.notePrivate === true,
    noteFriends: data.noteFriends === true,
  };
}

/**
 * The note text field with Save / Cancel (and Delete for an existing note),
 * flat on the page: an underlined field, no panel. Saving an empty field
 * clears the note. When this session may choose (useNoteChoice), a Public /
 * Private line under the field: the note's own home for an existing note,
 * the Settings default for a new one; saving with the other moves it.
 */
export function NoteEditor({
  rkey,
  initial,
  initialPrivate,
  initialFriends,
  ariaLabel,
  onDone,
  onCancel,
  refresh = true,
}: {
  rkey: string;
  initial: string;
  // Where the existing note is kept (ignored when there is none).
  initialPrivate?: boolean;
  initialFriends?: boolean;
  ariaLabel: string;
  onDone: (saved: SavedNote) => void;
  onCancel: () => void;
  // Refresh the router after a save (drops cached copies of the pages the
  // note shows on). Off when the caller refreshes, or goes back, itself.
  refresh?: boolean;
}) {
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState<"save" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const noteDefault = useNoteChoice();
  const home: NoteVisibility | null = initial.trim()
    ? initialPrivate
      ? "private"
      : initialFriends
        ? "friends"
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
      if (refresh) router.refresh();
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
      <NoteGrantLine visibility={visibility} />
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
          {/* With the visibility line the count sits on it. */}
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
 * line breaks (and, on your own notes, the log's tags as one quiet line),
 * the whole row one link to the note's page
 * (/note/<author>/<rkey>), where its likes, replies and (for your own)
 * editing live. Nothing else on the row is interactive.
 */
export function NoteRow({
  href,
  note,
  meta,
  tags,
  short = false,
  spoiler = false,
}: {
  href: string;
  note: string;
  meta: React.ReactNode;
  tags?: string[];
  short?: boolean;
  // Its author flagged the text as a spoiler: the row says so (the meta
  // line's grey), and the note's page shows it on a tap.
  spoiler?: boolean;
}) {
  const tagText = tagLine(tags);
  return (
    <li>
      <Link
        href={href}
        prefetch={false}
        className="-mx-2 block rounded-md px-2 pb-3 press-row focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        data-note-row
      >
        {meta}
        {/* Six lines at most, like every list of notes (NoteText); the note's page has it all. */}
        {spoiler ? (
          <span className="block text-sm text-gray-500" data-note-spoiler>
            Contains spoilers
          </span>
        ) : (
          <NoteText text={note} className={short ? "note-clamp-3" : ""} />
        )}
        {tagText && (
          <span className="mt-1 block truncate text-xs text-gray-500" data-note-tags>
            {tagText}
          </span>
        )}
      </Link>
    </li>
  );
}

export const metaLine = "block pb-1 pt-3 text-xs text-gray-500";
export const metaRow = `${metaLine} flex gap-1.5`;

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
    <section id="notes" aria-labelledby={headingId} className={`scroll-mt-20 ${className}`}>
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
  author,
  label,
  watches: initial,
}: {
  // The signed-in viewer (the notes' author, for their pages' links).
  author: string;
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
          ? { ...w, note: saved.note ?? undefined, notePrivate: saved.notePrivate, noteFriends: saved.noteFriends }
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
          href={noteHref(author, w.rkey)}
          note={w.note as string}
          tags={w.tags}
          meta={
            <span className={metaLine}>
              {w.watchedAt ? <WatchDate iso={w.watchedAt} precision={w.watchedAtPrecision} /> : "\u00a0"}
            </span>
          }
        />
      ))}
    </NotesList>
  );
}

export function Avatar({ url, name }: { url: string | null; name: string }) {
  return (
    <span className="relative inline-flex h-4 w-4 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-[8px] font-semibold leading-none text-gray-300">
      {url ? (
        <Image src={url} alt="" fill sizes="16px" loading="lazy" className="object-cover" />
      ) : (
        <span aria-hidden>{initials(name).slice(0, 1)}</span>
      )}
    </span>
  );
}

const GRANT_SEEN_KEY = "tvlog.friendsNotesGrantSeen";

/**
 * Friends have notes here, but this sign-in can't read them: one quiet line
 * with the sign-in, shown once per device (then never again on its own).
 */
export function FriendNotesGrant() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem(GRANT_SEEN_KEY)) return;
      localStorage.setItem(GRANT_SEEN_KEY, String(Date.now()));
    } catch {
      return;
    }
    setShow(true);
  }, []);
  if (!show) return null;
  return (
    <p className="mt-6 flex items-center justify-between gap-3 text-xs text-gray-500">
      <span>Friends left notes here. Sign in again to read them.</span>
      <button
        type="button"
        onClick={startFriendsGrant}
        className="-mr-2 min-h-11 shrink-0 px-2 text-sm font-medium text-gray-300 transition-colors hover:text-white"
      >
        Sign in
      </button>
    </p>
  );
}
