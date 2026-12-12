"use client";

import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { Avatar, NoteRow, WatchDate, metaLine, metaRow } from "@/components/DiaryNotes";
import { ChevronRightIcon } from "@/components/ui/icons/ChevronRightIcon";
import { sectionHeading } from "@/components/ui/headings";
import { noteHref } from "@/lib/routes";
import type { HereNote } from "@/lib/notesHere";

export type NotesTab = "friends" | "you";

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
    </span>
  ) : (
    <span className={metaRow}>
      {it.label && <span className="min-w-0 truncate">{it.label}</span>}
      {it.label && date && <span className="text-gray-600">·</span>}
      {date && <span className="shrink-0">{date}</span>}
      {!it.label && !date && " "}
    </span>
  );
  return <NoteRow href={noteHref(it.author, it.rkey)} note={it.text} tags={it.tags} meta={meta} short={short} />;
}

/** Friends | You, as /profile/notes' filter row: plain text radios, the chosen one bright. */
export function TabsControl({
  tab,
  onChoose,
  hrefs,
}: {
  tab: NotesTab;
  onChoose?: (t: NotesTab) => void;
  // On the full page the tabs are links (the URL holds the tab).
  hrefs?: Record<NotesTab, string>;
}) {
  const tabs: { v: NotesTab; label: string }[] = [
    { v: "friends", label: "Friends" },
    { v: "you", label: "You" },
  ];
  const cls = (on: boolean) =>
    `flex min-h-11 items-center px-2 text-sm transition-colors ${on ? "font-semibold text-white" : "text-gray-500 hover:text-gray-200"}`;
  return (
    <div role="radiogroup" aria-label="Whose notes" className="-ml-2 flex items-center" data-notes-tabs>
      {tabs.map(({ v, label }) =>
        hrefs ? (
          <Link key={v} href={hrefs[v]} replace scroll={false} prefetch={false} role="radio" aria-checked={tab === v} className={cls(tab === v)}>
            {label}
          </Link>
        ) : (
          <button key={v} type="button" role="radio" aria-checked={tab === v} onClick={() => onChoose?.(v)} className={cls(tab === v)}>
            {label}
          </button>
        ),
      )}
    </div>
  );
}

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

/**
 * The Notes section of a show, season or episode page: Friends | You, each a
 * preview of at most three notes (newest first; one per friend) and "All
 * notes" when there are more. The control shows only when both sides have
 * notes; it starts on Friends when friends have any.
 */
export default function NotesTabs({
  friends,
  you,
  friendsAll,
  youAll,
  after,
}: {
  friends: HereNote[];
  you: HereNote[];
  // The full page, when it holds more than the preview.
  friendsAll: string | null;
  youAll: string | null;
  // Under the rows (a quiet sign-in line for unreadable friends' notes).
  after?: ReactNode;
}) {
  const headingId = useId();
  const both = friends.length > 0 && you.length > 0;
  const [tab, setTab] = useState<NotesTab>(friends.length > 0 ? "friends" : "you");
  if (friends.length === 0 && you.length === 0) return after ?? null;
  const rows = tab === "friends" ? friends : you;
  const all = tab === "friends" ? friendsAll : youAll;
  return (
    <section id="notes" aria-labelledby={headingId} className="mt-8 scroll-mt-20" data-notes-here={tab}>
      <div className="flex items-center justify-between gap-3">
        <h2 id={headingId} className={sectionHeading}>
          Notes
        </h2>
        {both && <TabsControl tab={tab} onChoose={setTab} />}
      </div>
      <ul className="divide-y divide-gray-800/70">
        {rows.map((it) => (
          <HereRow key={it.key} it={it} short />
        ))}
      </ul>
      {all && <AllNotesRow href={all} />}
      {after}
    </section>
  );
}
