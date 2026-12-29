"use client";

import { Suspense, use, useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { Avatar, FriendNotesGrant, NoteRow, WatchDate, metaLine, metaRow } from "@/components/DiaryNotes";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";
import { sectionHeading } from "@/components/ui/headings";
import SegmentedControl, { type Segment } from "@/components/ui/SegmentedControl";
import { noteHref } from "@/lib/routes";
import { mergeNotes, previewRows, type HereNote } from "@/lib/notesHereCore";

export type NotesTab = "all" | "following" | "you";

/** One note row: friends' with the author first; your own with the episode and date. */
export function HereRow({ it, short }: { it: HereNote; short?: boolean }) {
  const date = it.at ? <WatchDate iso={it.at} precision={it.atPrecision} short /> : null;
  const meta = it.name ? (
    <span className={`${metaLine} flex items-center gap-1.5`}>
      <span className="flex min-w-0 shrink items-center gap-1 text-gray-400">
        <Avatar url={it.avatar ?? null} name={it.name} />
        <span className="min-w-0 truncate">{it.name}</span>
      </span>
      {it.label && (
        <>
          <span className="text-gray-600">·</span>
          <span className="min-w-0 truncate">{it.label}</span>
        </>
      )}
      {date && (
        <>
          <span className="text-gray-600">·</span>
          <span className="shrink-0">{date}</span>
        </>
      )}
      {/* Its author flagged it as containing spoilers (a Popfeed review or note): a word, nothing hidden. */}
      {it.spoiler && (
        <>
          <span className="text-gray-600">·</span>
          <span className="shrink-0" data-note-spoiler>
            Spoilers
          </span>
        </>
      )}
      {/* Your own friends-only or private note among everyone's (All):
          where it is kept, as the note's page says it. */}
      {it.own && it.home !== "public" && (
        <>
          <span className="text-gray-600">·</span>
          <span className="shrink-0" data-note-home-marker>
            {it.home === "friends" ? "Friends" : "Private"}
          </span>
        </>
      )}
    </span>
  ) : (
    <span className={metaRow}>
      {it.label && <span className="min-w-0 truncate">{it.label}</span>}
      {it.label && date && <span className="text-gray-600">·</span>}
      {date && <span className="shrink-0">{date}</span>}
      {it.spoiler && (
        <>
          {(it.label || date) && <span className="text-gray-600">·</span>}
          <span className="shrink-0" data-note-spoiler>
            Spoilers
          </span>
        </>
      )}
      {!it.label && !date && !it.spoiler && " "}
    </span>
  );
  return <NoteRow href={noteHref(it.author, it.rkey)} note={it.text} tags={it.tags} meta={meta} short={short} />;
}

const SEGMENTS: Segment<NotesTab>[] = [
  { value: "all", label: "All" },
  { value: "following", label: "Following" },
  { value: "you", label: "You" },
];

/** All | Following | You: the shared segmented control, across the width. On the full page its segments are links (the URL holds the tab). */
export function TabsControl({
  tab,
  onChoose,
  hrefs,
  panelId,
}: {
  tab: NotesTab;
  onChoose?: (t: NotesTab) => void;
  hrefs?: Record<NotesTab, string>;
  panelId?: string;
}) {
  return (
    <SegmentedControl
      label="Whose notes"
      segments={SEGMENTS}
      value={tab}
      onChange={onChoose}
      hrefFor={hrefs ? (v) => hrefs[v] : undefined}
      panelId={panelId}
      size="compact"
    />
  );
}

/** A tab with no notes: one quiet line. */
export const EMPTY_LINE: Record<NotesTab, string> = {
  all: "No notes here yet.",
  following: "Nobody you follow has a note here.",
  you: "You haven’t written a note here.",
};

/** "All notes ›": the full list of the tab's notes. */
export function AllNotesRow({ href }: { href: string }) {
  return (
    <Link
      href={href}
      prefetch={false}
      className="-mx-2 flex min-h-11 items-center justify-between rounded-md px-2 text-sm text-gray-400 transition-colors hover:text-white"
      data-notes-all
    >
      All notes
      <ChevronRightIcon className="h-4 w-4 text-gray-500" />
    </Link>
  );
}

interface Extra {
  items: HereNote[];
  needsGrant: boolean;
  more: boolean;
}

/**
 * The Notes section of a show, season or episode page: All | Following |
 * You (a compact segmented control right of the heading), each a preview of three notes (newest first; one per person while
 * that fills it) and "All notes" when there are more. All three segments
 * always (a tab with nothing says so in one quiet line); no section when no
 * tab has a note. It starts on Following when that has notes, else All,
 * else You. The public rows render
 * at once; friends-only notes (`extra`, with their own time budget) join the
 * Following tab when they arrive.
 */
export default function NotesTabs({
  all,
  following,
  you,
  extra,
  hrefs,
}: {
  // Public notes: everyone's; the people you follow; your own.
  all: HereNote[];
  following: HereNote[];
  you: HereNote[];
  // Friends-only notes of your mutuals, still on their way.
  extra: Promise<Extra>;
  // The full page per tab.
  hrefs: Record<NotesTab, string>;
}) {
  const [tab, setTab] = useState<NotesTab>(following.length > 0 ? "following" : all.length > 0 ? "all" : "you");
  const view = (x: Extra | null) => (
    <View all={all} following={x ? mergeNotes(following, x.items) : following} you={you} more={x?.more ?? false} grant={x?.needsGrant ?? false} hrefs={hrefs} tab={tab} setTab={setTab} />
  );
  return (
    <Suspense fallback={view(null)}>
      <WithExtra extra={extra} render={view} />
    </Suspense>
  );
}

function WithExtra({ extra, render }: { extra: Promise<Extra>; render: (x: Extra) => ReactNode }) {
  return render(use(extra));
}

function View({
  all,
  following,
  you,
  more,
  grant,
  hrefs,
  tab,
  setTab,
}: {
  all: HereNote[];
  following: HereNote[];
  you: HereNote[];
  more: boolean;
  grant: boolean;
  hrefs: Record<NotesTab, string>;
  tab: NotesTab;
  setTab: (t: NotesTab) => void;
}) {
  const headingId = useId();
  const panelId = useId();
  const lists: Record<NotesTab, HereNote[]> = { all, following, you };
  const grantLine = grant ? <FriendNotesGrant /> : null;
  // Nothing anywhere: no section. Otherwise all three segments, always (a
  // tab with nothing says so), so the control is the same on every page.
  if (all.length === 0 && following.length === 0 && you.length === 0) return grantLine;
  const rows = previewRows(lists[tab]);
  const hasMore = lists[tab].length > rows.length || (tab === "following" && more);
  return (
    <section id="notes" aria-labelledby={headingId} className="mt-8 scroll-mt-20" data-notes-here={tab}>
      <div className="flex items-center justify-between gap-3">
        <h2 id={headingId} className={sectionHeading}>
          Notes
        </h2>
        <TabsControl tab={tab} onChoose={setTab} panelId={panelId} />
      </div>
      <div id={panelId} role="tabpanel" aria-label={SEGMENTS.find((x) => x.value === tab)?.label}>
        {rows.length > 0 ? (
          <ul className="divide-y divide-gray-800/70">
            {rows.map((it) => (
              <HereRow key={it.key} it={it} short />
            ))}
          </ul>
        ) : (
          <p className="py-4 text-sm text-gray-500" data-notes-empty>
            {EMPTY_LINE[tab]}
          </p>
        )}
        {hasMore && <AllNotesRow href={hrefs[tab]} />}
      </div>
      {grantLine}
    </section>
  );
}
