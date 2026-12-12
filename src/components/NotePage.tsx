"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { refreshOnReturn } from "@/components/RouterSettle";
import NoteLike from "@/components/NoteLike";
import { NoteEditor } from "@/components/DiaryNotes";
import { useNoteChoice } from "@/components/NoteVisibility";
import { NoteThread, type NoteThreadHandle } from "@/components/NoteReplies";
import { ReplyIcon } from "@/components/ui/icons/ReplyIcon";
import { NOTE_GLYPH, noteControl, noteControlsEnd } from "@/components/ui/noteControls";
import { initials, shortAgo } from "@/lib/format";
import { episodeHref, profileHref, seasonHref, showHref } from "@/lib/routes";
import type { NotePageData } from "@/lib/notePage";
import { isOwnTag } from "@/lib/tags";

/**
 * /note/<author>/<rkey>, the one place a note is acted on: what it is on
 * (the show, the episode, each a link; "Friends" or "Private" once), who
 * wrote it and when, the text, then its heart and reply count, the replies
 * and the composer (NoteThread) on a public or friends-only note. On your
 * own note, "Edit" opens the same editor the note rows used to (text,
 * Public / Friends / Private, "Delete note", and the same sign-in-again
 * line); deleting goes back where you came from. A private note has no
 * likes or replies.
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
  // load). That page comes back from the router's cache at once, scroll and
  // all, still showing the note; it is then refreshed in place
  // (refreshOnReturn, RouterSettle).
  function leave() {
    if (window.history.length > 1) {
      refreshOnReturn();
      router.back();
    } else router.replace(epHref);
  }

  return (
    <article data-note-page={note.audience}>
      {/* What it is on, as the episode page heads itself: the show (a link)
          small above, the episode large with "S2E4" as its quiet prefix. A
          note on a season or the whole show: the show is the title. */}
      {ep ? (
        <>
          <p className="text-sm text-gray-400">
            <Link href={showHref(note.tmdbId)} prefetch={false} className="transition-colors hover:text-gray-200">
              {note.title ?? "Show"}
            </Link>
            {home && <span className="text-gray-600"> · </span>}
            {home && <span className="text-gray-500" data-note-home>{home}</span>}
          </p>
          <h1 className="mt-0.5 text-xl font-bold leading-snug tracking-tight">
            <Link href={epHref} prefetch={false} className="transition-colors hover:text-gray-300" data-note-episode>
              <span className="font-semibold text-gray-500">{ep}</span>
              {note.episodeTitle && <span> · {note.episodeTitle}</span>}
            </Link>
          </h1>
        </>
      ) : (
        <>
          <h1 className="text-xl font-bold leading-snug tracking-tight">
            <Link href={showHref(note.tmdbId)} prefetch={false} className="transition-colors hover:text-gray-300">
              {note.title ?? "Show"}
            </Link>
          </h1>
          {(note.season !== null || home) && (
            <p className="mt-0.5 text-sm text-gray-500">
              {note.season !== null && (
                <Link href={seasonHref(note.tmdbId, note.season)} prefetch={false} className="text-gray-400 transition-colors hover:text-gray-200">
                  Season {note.season}
                </Link>
              )}
              {note.season !== null && home && <span className="text-gray-600"> · </span>}
              {home && <span data-note-home>{home}</span>}
            </p>
          )}
        </>
      )}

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
            refresh={false}
            onCancel={() => setEditing(false)}
            onDone={(saved) => {
              if (!saved.note) return leave();
              // The new text and home come back with the refresh (which also
              // drops the cached copies of the lists the note is on; going
              // back fetches them again, RouterSettle keeps the scroll).
              setEditing(false);
              router.refresh();
            }}
          />
        </div>
      ) : (
        <>
          <p className="mt-3 whitespace-pre-wrap break-words text-base leading-relaxed text-gray-100" data-note-text>
            {note.text}
          </p>
          {/* Your own log's tags, with the note (never on someone else's). */}
          {note.own && <NoteTags tags={note.tags} />}
          <div className="mt-3 flex items-center">
            {note.own && (
              <button
                type="button"
                onClick={() => setEditing(true)}
                aria-label={`Edit note for ${label}`}
                // As tall as the heart and reply controls beside it (44px to tap,
                // no taller in the row), so the replies start as close below.
                className="-my-3 -ml-2 min-h-11 px-2 text-sm font-medium text-gray-400 transition-colors hover:text-white"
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

/**
 * The log's tags as luggage tags: each a small label with a pointed, punched
 * left end (.note-tag in globals.css), wrapping to more lines when there are
 * many. Not links yet: each <li> holds one tag, so wrapping its label in a
 * link to that tag's watches later is a one-line change.
 */
function NoteTags({ tags }: { tags?: string[] }) {
  const own = (tags ?? []).filter(isOwnTag);
  if (own.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Tags" data-note-tags>
      {own.map((t) => (
        <li key={t} className="min-w-0 max-w-full">
          <span className="note-tag">{t}</span>
        </li>
      ))}
    </ul>
  );
}
