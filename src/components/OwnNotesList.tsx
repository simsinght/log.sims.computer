"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import ClampedText from "@/components/ClampedText";
import { NoteEditor, WatchDate, type SavedNote } from "@/components/DiaryNotes";
import { startFriendsGrant, useNoteChoice } from "@/components/NoteVisibility";
import { FilterStatus, PagedEmpty, PagedRows, useKeptPages, usePagedLoad } from "@/components/HistoryPaging";
import {
  createSnapshotStore,
  peekRestore,
  useKeepPage,
  useKeepScroll,
  useRestoreDecision,
} from "@/lib/useHistorySnapshot";
import type { ListPart } from "@/lib/historySnapshot";
import type { OwnNoteEntry, OwnNotesPage } from "@/lib/ownNotes";
import { useNoteReplies } from "@/components/NoteReplies";
import { noteHomeLabel, type NoteHome, type NotesFilter } from "@/lib/ownNotesCore";

const ENDPOINT = "/api/profile/notes";

// /profile/notes as it was left, for coming back to it from an episode
// (History's snapshot machinery, src/lib/historySnapshot.ts, in a store of
// its own). The list is kept under the "episodes" view.
export const notesSnapshots = createSnapshotStore();

const FILTERS: { value: NotesFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "public", label: "Public" },
  { value: "friends", label: "Friends" },
  { value: "private", label: "Private" },
];

function queryFor(filter: NotesFilter): string {
  return filter === "all" ? "" : `home=${filter}`;
}

function filterOf(query: string | null | undefined): NotesFilter {
  const v = new URLSearchParams(query ?? "").get("home");
  return v === "public" || v === "friends" || v === "private" ? v : "all";
}

function combine(have: OwnNoteEntry[], rows: OwnNoteEntry[]): OwnNoteEntry[] {
  const seen = new Set(have.map((e) => e.rkey));
  return [...have, ...rows.filter((e) => !seen.has(e.rkey))];
}

function homeOf(saved: SavedNote): NoteHome {
  return saved.notePrivate ? "private" : saved.noteFriends ? "friends" : "public";
}

function NoteEntry({
  entry,
  account,
  onSaved,
}: {
  entry: OwnNoteEntry;
  account?: string;
  onSaved: (saved: SavedNote) => void;
}) {
  const [editing, setEditing] = useState(false);
  const label = noteHomeLabel(entry.home);
  const name = entry.title ? `${entry.title} ${entry.episodeLine}` : entry.episodeLine;
  // Replies on a public or friends note: the bubble on the meta line, the thread under the text.
  const replies = useNoteReplies(
    account && entry.replyCount !== undefined && entry.home !== "private" && entry.note !== null
      ? {
          author: account,
          rkey: entry.rkey,
          audience: entry.home === "friends" ? "friends" : "public",
          count: entry.replyCount,
          viewer: account,
          label: entry.episodeLine.split(" · ")[0] ?? entry.episodeLine,
        }
      : null,
  );
  return (
    <li className="py-3">
      {/* Title and episode together are the link (a direct child of the
          row, so a quiet refresh keeps the row on screen in place). */}
      <Link href={entry.href} prefetch={false} className="block min-w-0 transition-colors hover:text-white">
        {entry.title && <span className="block truncate text-sm font-medium text-gray-100">{entry.title}</span>}
        <span className="block truncate text-xs text-gray-400">{entry.episodeLine}</span>
      </Link>
      <div className="flex items-center gap-1.5 pt-0.5 text-xs text-gray-500">
        {entry.watchedAt && <WatchDate iso={entry.watchedAt} precision={entry.watchedAtPrecision} />}
        {label && (
          <>
            {entry.watchedAt && <span className="text-gray-600">·</span>}
            <span className="text-gray-600">{label}</span>
          </>
        )}
        {!editing && entry.note !== null && (
          <span className="-my-3 -mr-2 ml-auto flex items-center">
            {replies.button}
            <button
              type="button"
              onClick={() => setEditing(true)}
              aria-label={`Edit note for ${name}`}
              className="min-h-11 px-2 text-xs font-medium text-gray-400 transition-colors hover:text-white"
            >
              Edit
            </button>
          </span>
        )}
      </div>
      <div className="mt-1.5">
        {editing ? (
          <NoteEditor
            rkey={entry.rkey}
            initial={entry.note ?? ""}
            initialPrivate={entry.home === "private"}
            initialFriends={entry.home === "friends"}
            ariaLabel={`Note for ${name}`}
            onCancel={() => setEditing(false)}
            onDone={(saved) => {
              setEditing(false);
              onSaved(saved);
            }}
          />
        ) : entry.note !== null ? (
          <ClampedText text={entry.note} className="whitespace-pre-wrap break-words" />
        ) : (
          <p className="text-sm text-gray-600">Couldn’t load this note just now.</p>
        )}
        {!editing && entry.tags && entry.tags.length > 0 && (
          <p className="mt-1 truncate text-xs text-gray-500">{entry.tags.join(" · ")}</p>
        )}
        {!editing && replies.thread}
      </div>
    </li>
  );
}

export function NotesSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <ul aria-hidden className="animate-pulse divide-y divide-gray-800/70">
      {Array.from({ length: rows }).map((_, i) => (
        <li key={i} className="py-3">
          <div className="h-3.5 w-2/5 rounded bg-raised" />
          <div className="mt-1.5 h-3 w-1/3 rounded bg-raised" />
          <div className="mt-3 h-3 w-full rounded bg-raised" />
          <div className="mt-1.5 h-3 w-4/5 rounded bg-raised" />
        </li>
      ))}
    </ul>
  );
}

/**
 * The owner's notes, newest first across Public, Friends and Private: the
 * first page server-rendered (`initial`; null while restoring from the
 * loading fallback), "Load more" for the next. A text filter row (All ·
 * Public · Friends · Private) when notes sit in more than one home. Coming
 * back from an episode restores the rows, the filter and the scroll.
 */
export default function OwnNotesList({
  initial,
  account,
}: {
  initial: OwnNotesPage | null;
  account?: string;
}) {
  const restore = useRestoreDecision(account, notesSnapshots);
  const [restored] = useState(() => (restore?.lists.episodes as ListPart<OwnNoteEntry> | undefined) ?? null);
  useKeepPage({ view: "episodes" }, [], notesSnapshots);
  useKeepScroll(restore, notesSnapshots);
  // Asked now so the editor opens with its visibility line in place.
  useNoteChoice();

  const [entries, setEntries] = useState<OwnNoteEntry[]>(restored?.rows ?? initial?.entries ?? []);
  const [cursor, setCursor] = useState<string | undefined>(restored ? restored.cursor : initial?.cursor);
  const [shownQuery, setShownQuery] = useState(restored?.shownQuery ?? "");
  const [query, setQuery] = useState(shownQuery);
  const counts = initial?.counts;

  const land = useCallback((body: unknown, q: string, from?: string) => {
    const page = body as OwnNotesPage;
    setEntries((have) => (from ? combine(have, page.entries) : page.entries));
    setCursor(page.cursor);
    setShownQuery(q);
  }, []);
  const { load, loading, failed, started } = usePagedLoad(ENDPOINT, land);
  useKeptPages<OwnNoteEntry>({
    view: "episodes",
    endpoint: ENDPOINT,
    active: true,
    restored,
    part: { rows: entries, cursor, shownQuery },
    toPage: (body) => {
      const page = body as OwnNotesPage;
      return { rows: page.entries, cursor: page.cursor };
    },
    combine,
    started,
    apply: (fresh) => {
      setEntries(fresh.rows);
      setCursor(fresh.cursor);
    },
    store: notesSnapshots,
  });

  const filter = filterOf(query);
  function choose(next: NotesFilter) {
    const q = queryFor(next);
    if (q === query) return;
    setQuery(q);
    void load(q);
  }

  const update = (rkey: string, saved: SavedNote) =>
    setEntries((list) =>
      saved.note
        ? list.map((e) => (e.rkey === rkey ? { ...e, note: saved.note, home: homeOf(saved) } : e))
        : list.filter((e) => e.rkey !== rkey),
    );

  // Only homes that hold notes, and only when there is a choice to make.
  const homes = counts ? FILTERS.filter((f) => f.value === "all" || counts[f.value] > 0) : [];
  const filterRow = homes.length > 2 && (
    <div role="radiogroup" aria-label="Which notes" className="-ml-2 flex items-center">
      {homes.map((f) => (
        <button
          key={f.value}
          type="button"
          role="radio"
          aria-checked={filter === f.value}
          onClick={() => choose(f.value)}
          className={`min-h-11 px-2 text-sm transition-colors ${
            filter === f.value ? "font-semibold text-white" : "text-gray-500 hover:text-gray-200"
          }`}
        >
          {f.label}
        </button>
      ))}
    </div>
  );
  const hiddenLine = initial?.hidden && (
    <p className="mb-3 flex items-center justify-between gap-3 text-xs text-gray-500">
      <span>Some of your notes need a new sign-in.</span>
      <button
        type="button"
        onClick={startFriendsGrant}
        className="-mr-2 min-h-11 shrink-0 px-2 text-sm font-medium text-gray-300 transition-colors hover:text-white"
      >
        Sign in
      </button>
    </p>
  );

  const stale = shownQuery !== query;
  const status = <FilterStatus stale={stale} failed={failed} onRetry={() => void load(query)} />;
  if (entries.length === 0 && !cursor) {
    return (
      <>
        {hiddenLine}
        {filterRow}
        <PagedEmpty status={status} stale={stale}>
          {filter === "all" ? "No notes yet." : "No notes here."}
        </PagedEmpty>
      </>
    );
  }
  return (
    <>
      {hiddenLine}
      {filterRow}
      <PagedRows
        status={status}
        stale={stale}
        cursor={cursor}
        loading={loading}
        failed={failed}
        onMore={() => {
          if (cursor && !loading) void load(shownQuery, cursor);
        }}
      >
        <ul className="divide-y divide-gray-800/70">
          {entries.map((e) => (
            <NoteEntry key={e.rkey} entry={e} account={account} onSaved={(saved) => update(e.rkey, saved)} />
          ))}
        </ul>
      </PagedRows>
      <p className="mt-4 text-center text-xs">
        <Link href="/history" prefetch={false} className="text-gray-500 transition-colors hover:text-gray-300">
          Search notes in History
        </Link>
      </p>
    </>
  );
}

/**
 * While /profile/notes is fetched again on the way back: the rows as they
 * were left (the snapshot), else the skeleton.
 */
export function NotesFallback() {
  const [restorable] = useState(() => peekRestore(notesSnapshots) !== null);
  if (!restorable) return <NotesSkeleton />;
  return <OwnNotesList initial={null} />;
}
