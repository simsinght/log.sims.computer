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
import NoteLike, { type NoteLikeProps } from "@/components/NoteLike";
import { NoteReplyLink, type NoteRepliesProps } from "@/components/NoteReplies";
import { noteControlsEnd } from "@/components/ui/noteControls";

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
  // The note is kept in the account's friends space (friends-only).
  noteFriends?: boolean;
  // Its heart (likes on notes): on your own note, the count of likes and
  // who; absent for a private note or without the index.
  like?: NoteLikeProps;
  // Its replies (a bubble with the count, opening the note's page); absent for a
  // private note or without the index.
  replies?: NoteRepliesProps;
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
export function WatchDate({ iso, precision }: { iso: string; precision?: WatchPrecision }) {
  const [text, setText] = useState(() => formatDate(iso, precision, "UTC"));
  useEffect(() => setText(formatDate(iso, precision)), [iso, precision]);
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
}: {
  rkey: string;
  initial: string;
  // Where the existing note is kept (ignored when there is none).
  initialPrivate?: boolean;
  initialFriends?: boolean;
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
 * line breaks. When `editable` (the viewer's own note — the only kind shown
 * today), the text is a button that turns into the editor in place; anything
 * interactive in `meta` (the episode link) stays a sibling, never nested.
 */
function NoteRow({
  rkey,
  note,
  notePrivate,
  noteFriends,
  meta,
  editLabel,
  editable,
  onChange,
  aside,
  replies,
}: {
  rkey: string;
  note: string;
  notePrivate?: boolean;
  noteFriends?: boolean;
  meta: React.ReactNode;
  // Right of the meta line (the note's heart); a sibling, never inside a link.
  aside?: React.ReactNode;
  editLabel: string;
  editable: boolean;
  onChange: (saved: SavedNote) => void;
  // The note's replies: the bubble beside the heart (it opens the note's page).
  replies?: NoteRepliesProps;
}) {
  const [editing, setEditing] = useState(false);
  const textId = useId();
  const side =
    aside || replies ? (
      <>
        {replies && <NoteReplyLink {...replies} />}
        {aside}
      </>
    ) : null;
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
      {side ? (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">{meta}</div>
          <div className={`${noteControlsEnd} pt-2.5`}>{side}</div>
        </div>
      ) : (
        meta
      )}
      {editing ? (
        <NoteEditor
          rkey={rkey}
          initial={note}
          initialPrivate={notePrivate}
          initialFriends={noteFriends}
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

// A small grey word after the date for a note kept in the private space
// ("Private") or the friends space ("Friends").
function PrivateMark({ show, friends, lead = true }: { show?: boolean; friends?: boolean; lead?: boolean }) {
  if (!show && !friends) return null;
  return (
    <>
      {lead && <span className="text-gray-600"> · </span>}
      <span className="text-gray-600">{show ? "Private" : "Friends"}</span>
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
          rkey={w.rkey}
          note={w.note as string}
          notePrivate={w.notePrivate}
          noteFriends={w.noteFriends}
          editable
          editLabel={`Edit note for ${label}`}
          aside={w.like && !w.notePrivate ? <NoteLike {...w.like} /> : null}
          replies={w.replies && !w.notePrivate ? w.replies : undefined}
          meta={
            <div className={metaLine}>
              {w.watchedAt ? (
                <WatchDate iso={w.watchedAt} precision={w.watchedAtPrecision} />
              ) : w.notePrivate || w.noteFriends ? null : (
                "\u00a0"
              )}
              <PrivateMark show={w.notePrivate} friends={w.noteFriends} lead={!!w.watchedAt} />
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
          noteFriends={item.noteFriends}
          editable
          editLabel={`Edit note for ${item.label}`}
          aside={item.like && !item.notePrivate ? <NoteLike {...item.like} /> : null}
          replies={item.replies && !item.notePrivate ? item.replies : undefined}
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
              {(item.notePrivate || item.noteFriends) && (
                <>
                  <span className="text-gray-600">·</span>
                  <span className="shrink-0 text-gray-600">{item.notePrivate ? "Private" : "Friends"}</span>
                </>
              )}
            </Link>
          }
          onChange={({ note, notePrivate, noteFriends }) =>
            setItems((list) =>
              note
                ? list.map((i) =>
                    i.rkey === item.rkey ? { ...i, note, notePrivate, noteFriends } : i,
                  )
                : list.filter((i) => i.rkey !== item.rkey),
            )
          }
        />
      ))}
    </NotesList>
  );
}

/** One friend's note as the page hands it over (src/components/ShowNotes.tsx FriendNotes). */
export interface FriendNoteEntry {
  key: string;
  name: string;
  profileHref: string;
  avatar: string | null;
  text: string;
  // When it was last written (ISO), for the date.
  at: string;
  // On show and season pages: "S2 · E4 — Title" and its link.
  label?: string;
  href?: string;
  // The heart: like it (and, on a friends-only note, only your own state).
  like?: NoteLikeProps;
  // Its replies (the count, opening the note's page).
  replies?: NoteRepliesProps;
}

function Avatar({ url, name }: { url: string | null; name: string }) {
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

/**
 * Friends' notes (friends-only notes of the viewer's tvlog mutuals), in the
 * notes area under the viewer's own: the same flat rows, not editable, each
 * headed by the author (avatar and name, linking to their profile), then
 * the episode on show and season pages, then the date. Newest first; a
 * quiet line when more were left out.
 */
export function FriendNotesSection({ items, more }: { items: FriendNoteEntry[]; more: boolean }) {
  const headingId = useId();
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="mt-8">
      <h2 id={headingId} className={`mb-1 ${sectionHeading}`}>
        Friends&rsquo; notes
      </h2>
      <ul className="divide-y divide-gray-800/70">
        {items.map((it) => (
          <NoteRow
            key={it.key}
            rkey={it.key}
            note={it.text}
            editable={false}
            editLabel=""
            onChange={() => {}}
            aside={it.like ? <NoteLike {...it.like} /> : null}
            replies={it.replies}
            meta={
              <div className={`${metaLine} flex items-center gap-1.5`}>
                <Link
                  href={it.profileHref}
                  prefetch={false}
                  className="flex min-w-0 shrink items-center gap-1 text-gray-400 transition-colors hover:text-gray-200"
                >
                  <Avatar url={it.avatar} name={it.name} />
                  <span className="min-w-0 truncate">{it.name}</span>
                </Link>
                {it.label && it.href && (
                  <>
                    <span className="text-gray-600">·</span>
                    <Link
                      href={it.href}
                      prefetch={false}
                      className="shrink-0 transition-colors hover:text-gray-300"
                    >
                      {it.label}
                    </Link>
                  </>
                )}
                <span className="text-gray-600">·</span>
                <span className="shrink-0">
                  <WatchDate iso={it.at} />
                </span>
              </div>
            }
          />
        ))}
      </ul>
      {more && <p className="pt-1 text-xs text-gray-600">More from friends not shown.</p>}
    </section>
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
