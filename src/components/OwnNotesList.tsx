"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import NoteText from "@/components/NoteText";
import { WatchDate } from "@/components/DiaryNotes";
import { startFriendsGrant } from "@/components/NoteVisibility";
import { FilterStatus, PagedEmpty, PagedRows, useKeptPages, usePagedLoad } from "@/components/HistoryPaging";
import {
  createSnapshotStore,
  peekRestore,
  useKeepPage,
  useKeepScroll,
  useRestoreDecision,
} from "@/lib/client/useHistorySnapshot";
import type { ListPart } from "@/lib/historySnapshot";
import type { OwnNoteEntry, OwnNotesPage } from "@/lib/ownNotes";
import type { NotesFilter } from "@/lib/ownNotesCore";
import { noteHref } from "@/lib/routes";
import { tagLine } from "@/lib/tags";

const ENDPOINT = "/api/profile/notes";

// /profile/notes as it was left, for coming back to it from an episode
// (History's snapshot machinery, src/lib/historySnapshot.ts, in a store of
// its own). The list is kept under the "episodes" view.
export const notesSnapshots = createSnapshotStore();
// Someone else's notes (/profile/<actor>/notes): one store of their own, so
// visiting theirs never replaces the slot of your own list. A snapshot only
// ever restores at the URL it was taken on, so one is enough.
export const othersNotesSnapshots = createSnapshotStore();
type SnapshotStore = typeof notesSnapshots;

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

/**
 * One note: what it is on (title, with the date at the right; episode), and
 * the text (six lines at most, NoteText), the whole row one link to the note's page,
 * where its likes, replies and editing live.
 */
function NoteEntry({ entry }: { entry: OwnNoteEntry }) {
  return (
    <li>
      <Link
        href={noteHref(entry.author, entry.rkey)}
        prefetch={false}
        className="-mx-2 block rounded-md px-2 py-3 press-row focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
        data-note-row
      >
        {/* Title, and the date at the right end of its line (the title gives way). */}
        <span className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-gray-100">{entry.title || entry.episodeLine}</span>
          {entry.watchedAt && (
            <span className="shrink-0 whitespace-nowrap text-xs text-gray-500">
              <WatchDate iso={entry.watchedAt} precision={entry.watchedAtPrecision} short />
            </span>
          )}
        </span>
        {(entry.title && entry.episodeLine) || entry.spoiler ? (
          <span className="block truncate text-xs text-gray-400">
            {entry.title && entry.episodeLine}
            {/* Its author flagged it as containing spoilers (a Popfeed note): a word, nothing hidden. */}
            {entry.spoiler && (
              <span className="text-gray-500" data-note-spoiler>
                {entry.title && entry.episodeLine ? " · " : ""}Spoilers
              </span>
            )}
          </span>
        ) : null}
        {entry.note !== null ? (
          <NoteText text={entry.note} className="mt-1.5" />
        ) : (
          <span className="mt-1.5 block text-sm text-gray-600">Couldn’t load this note just now.</span>
        )}
        {tagLine(entry.tags) && (
          <span className="mt-1 block truncate text-xs text-gray-500" data-note-tags>
            {tagLine(entry.tags)}
          </span>
        )}
      </Link>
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
 * loading fallback), "Load more" for the next, nothing after the last. A
 * text filter row (All · Public · Friends · Private), all four whenever
 * there are notes at all. Coming back from a note restores the rows, the
 * filter and the scroll.
 */
export default function OwnNotesList({
  initial,
  account,
  endpoint = ENDPOINT,
  store = notesSnapshots,
  filters = true,
}: {
  initial: OwnNotesPage | null;
  account?: string;
  // Someone else's notes: their API, their snapshot store, and no filter
  // row (Public / Friends / Private is the owner's own sorting).
  endpoint?: string;
  store?: SnapshotStore;
  filters?: boolean;
}) {
  const restore = useRestoreDecision(account, store);
  const [restored] = useState(() => (restore?.lists.episodes as ListPart<OwnNoteEntry> | undefined) ?? null);
  useKeepPage({ view: "episodes" }, [], store);
  useKeepScroll(restore, store);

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
  const { load, loading, failed, started } = usePagedLoad(endpoint, land);
  useKeptPages<OwnNoteEntry>({
    view: "episodes",
    endpoint,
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
    store,
  });

  const filter = filterOf(query);
  function choose(next: NotesFilter) {
    const q = queryFor(next);
    if (q === query) return;
    setQuery(q);
    void load(q);
  }

  // All four homes, always, once there are notes at all (a home with none
  // just shows its empty line): hiding one made it look unsupported.
  const anyNotes = counts ? counts.all > 0 : entries.length > 0 || filter !== "all";
  const filterRow = filters && anyNotes && (
    <div role="radiogroup" aria-label="Which notes" className="-ml-2 flex items-center">
      {FILTERS.map((f) => (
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
          {filter === "all" ? "No notes yet." : `No ${filter} notes.`}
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
        endLine={false}
      >
        <ul className="divide-y divide-gray-800/70">
          {entries.map((e) => (
            <NoteEntry key={e.rkey} entry={e} />
          ))}
        </ul>
      </PagedRows>
    </>
  );
}

/**
 * While /profile/notes is fetched again on the way back: the rows as they
 * were left (the snapshot), else the skeleton.
 */
export function NotesFallback({ others = false }: { others?: boolean } = {}) {
  const store = others ? othersNotesSnapshots : notesSnapshots;
  const [restorable] = useState(() => peekRestore(store) !== null);
  // Someone else's list is fetched from /api/profile/<actor>/notes: the page's own path under /api.
  const [endpoint] = useState(() => (others && typeof window !== "undefined" ? `/api${window.location.pathname}` : undefined));
  if (!restorable || (others && !endpoint)) return <NotesSkeleton />;
  return others ? <OwnNotesList initial={null} endpoint={endpoint} store={store} filters={false} /> : <OwnNotesList initial={null} />;
}
