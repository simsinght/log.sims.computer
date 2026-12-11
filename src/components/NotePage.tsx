"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import NoteLike from "@/components/NoteLike";
import { NoteEditor } from "@/components/DiaryNotes";
import { useNoteChoice } from "@/components/NoteVisibility";
import { NoteThread, type NoteThreadHandle } from "@/components/NoteReplies";
import { ReplyIcon } from "@/components/ui/icons/ReplyIcon";
import { NOTE_GLYPH, noteControl, noteControlsEnd } from "@/components/ui/noteControls";
import { initials, shortAgo } from "@/lib/format";
import { episodeHref, profileHref, showHref } from "@/lib/routes";
import type { NotePageData } from "@/lib/notePage";

/**
 * /note/<author>/<rkey>, the one place a note is acted on: what it is on
 * (the show, the episode, each a link; "Friends" or "Private" once), who
 * wrote it and when, the text, then its heart and reply count, the replies
 * and the composer (NoteThread) on a public or friends-only note. On your
 * own note, "Edit" opens the same editor the note rows used to (text,
 * Public / Friends / Private, "Delete note", and the same sign-in-again
 * line); deleting goes back where you came from. A private note has no
 * likes or replies. No spoiler reveal here: Activity's hidden notes open
 * this page on purpose.
 */
export default function NoteView({ note, viewer }: { note: NotePageData; viewer: string }) {
  const router = useRouter();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);
  const [editing, setEditing] = useState(false);
  const [count, setCount] = useState(note.replies.length);
  // Asked now so the editor opens with its visibility line in place.
  useNoteChoice();
  const thread = useRef<NoteThreadHandle>(null);
  const social = note.audience !== "private";
  const ep = note.season !== null && note.episode !== null ? `S${note.season}E${note.episode}` : null;
  const label = ep ?? note.title ?? "this show";
  const epHref =
    note.season !== null && note.episode !== null ? episodeHref(note.tmdbId, note.season, note.episode) : showHref(note.tmdbId);
  const home = note.audience === "friends" ? "Friends" : note.audience === "private" ? "Private" : null;

  // The note is gone: back where you came from (or its episode on a direct
  // load). Going back restores that page as it was, deleted note and all,
  // and a router refresh there doesn't replace its streamed notes section,
  // so once its URL is back the page is loaded again (the browser keeps the
  // scroll).
  function leave() {
    if (window.history.length > 1) {
      const from = window.location.pathname;
      const started = Date.now();
      const settle = () => {
        if (window.location.pathname !== from) window.location.reload();
        else if (Date.now() - started < 5_000) setTimeout(settle, 50);
      };
      router.back();
      setTimeout(settle, 50);
    } else router.replace(epHref);
  }

  return (
    <article data-note-page={note.audience}>
      <h1 className="text-xl font-bold leading-snug tracking-tight">
        <Link href={showHref(note.tmdbId)} prefetch={false} className="transition-colors hover:text-gray-300">
          {note.title ?? "Show"}
        </Link>
      </h1>
      <p className="mt-0.5 text-sm text-gray-500">
        {ep && (
          <Link href={epHref} prefetch={false} className="text-gray-400 transition-colors hover:text-gray-200">
            {ep}
          </Link>
        )}
        {ep && home && <span className="text-gray-600"> · </span>}
        {home && <span data-note-home>{home}</span>}
      </p>

      <div className="mt-5 flex items-center gap-2 text-sm">
        <Link
          href={profileHref(note.author.handle ?? note.author.did)}
          prefetch={false}
          className="flex min-w-0 items-center gap-2 text-gray-200 transition-colors hover:text-white"
        >
          <span className="relative inline-flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-xs font-semibold text-gray-300">
            {note.author.avatar ? (
              <Image src={note.author.avatar} alt="" fill sizes="28px" className="object-cover" />
            ) : (
              <span aria-hidden>{initials(note.author.name).slice(0, 1)}</span>
            )}
          </span>
          <span className="min-w-0 truncate font-medium">{note.author.name}</span>
        </Link>
        {now !== null && note.createdMs !== null && (
          <>
            <span className="text-gray-600">·</span>
            <span className="shrink-0 text-xs tabular-nums text-gray-500">{shortAgo(note.createdMs, now)}</span>
          </>
        )}
      </div>

      {editing ? (
        <div className="mt-3" data-note-editor>
          <NoteEditor
            rkey={note.rkey}
            initial={note.text}
            initialPrivate={note.audience === "private"}
            initialFriends={note.audience === "friends"}
            ariaLabel={`Note for ${label}`}
            onCancel={() => setEditing(false)}
            onDone={(saved) => {
              if (!saved.note) return leave();
              // The editor refreshes the page: the new text and home come back with it.
              setEditing(false);
            }}
          />
        </div>
      ) : (
        <>
          <p className="mt-3 whitespace-pre-wrap break-words text-base leading-relaxed text-gray-100" data-note-text>
            {note.text}
          </p>
          <div className="mt-3 flex items-center">
            {note.own && (
              <button
                type="button"
                onClick={() => setEditing(true)}
                aria-label={`Edit note for ${label}`}
                className="-ml-2 min-h-11 px-2 text-sm font-medium text-gray-400 transition-colors hover:text-white"
                data-note-edit
              >
                Edit
              </button>
            )}
            {social && (
              <div className={`${noteControlsEnd} ml-auto`}>
                <button
                  type="button"
                  onClick={() => thread.current?.focus()}
                  aria-label={`${count ? `${count} ${count === 1 ? "reply" : "replies"}. ` : ""}Reply to the note on ${label}`}
                  className={`${noteControl} text-gray-600 hover:text-gray-400`}
                  data-note-replies={count}
                >
                  <ReplyIcon size={NOTE_GLYPH} className="block" />
                  {count ? <span className="text-gray-500">{count}</span> : null}
                </button>
                {note.like && (
                  <NoteLike
                    author={note.author.did}
                    rkey={note.rkey}
                    audience={note.audience === "friends" ? "friends" : "public"}
                    view={note.like}
                    viewer={viewer}
                    label={label}
                  />
                )}
              </div>
            )}
          </div>
        </>
      )}
      {social && (
        <div className={`mt-3 border-t border-gray-800/70 ${editing ? "hidden" : ""}`}>
          <NoteThread
            ref={thread}
            author={note.author.did}
            rkey={note.rkey}
            audience={note.audience === "friends" ? "friends" : "public"}
            viewer={viewer}
            label={label}
            initial={note.replies}
            partial={note.partial}
            onCount={setCount}
          />
        </div>
      )}
    </article>
  );
}
