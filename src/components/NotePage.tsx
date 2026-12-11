"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import NoteLike from "@/components/NoteLike";
import { NoteThread, type NoteThreadHandle } from "@/components/NoteReplies";
import { ReplyIcon } from "@/components/ui/icons/ReplyIcon";
import { NOTE_GLYPH, noteControl, noteControlsEnd } from "@/components/ui/noteControls";
import { useReplyCount } from "@/lib/client/replyCounts";
import { initials, shortAgo } from "@/lib/format";
import { episodeHref, profileHref, showHref } from "@/lib/routes";
import type { NotePageData } from "@/lib/notePage";

/**
 * /note/<author>/<rkey>: what the note is on (the show, the episode, each a
 * link; "Friends" once for a friends-only note), who wrote it and when, the
 * text with its heart and reply count, then the replies and the composer
 * (NoteThread). No spoiler reveal here: every way in (a row's reply
 * control, shown only once its note is; a notification about your own
 * note) has already shown the note.
 */
export default function NoteView({ note, viewer }: { note: NotePageData; viewer: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);
  const thread = useRef<NoteThreadHandle>(null);
  const count = useReplyCount(note.author.did, note.rkey, note.replies.length);
  const ep = note.season !== null && note.episode !== null ? `S${note.season}E${note.episode}` : null;
  const label = ep ?? note.title ?? "this show";
  const epHref =
    note.season !== null && note.episode !== null ? episodeHref(note.tmdbId, note.season, note.episode) : showHref(note.tmdbId);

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
        {ep && note.audience === "friends" && <span className="text-gray-600"> · </span>}
        {note.audience === "friends" && <span>Friends</span>}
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

      <p className="mt-3 whitespace-pre-wrap break-words text-base leading-relaxed text-gray-100" data-note-text>
        {note.text}
      </p>
      <div className="mt-3 flex justify-end">
        <div className={noteControlsEnd}>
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
              audience={note.audience}
              view={note.like}
              viewer={viewer}
              label={label}
            />
          )}
        </div>
      </div>
      <div className="mt-3 border-t border-gray-800/70">
        <NoteThread
          ref={thread}
          author={note.author.did}
          rkey={note.rkey}
          audience={note.audience}
          viewer={viewer}
          label={label}
          initial={note.replies}
          partial={note.partial}
        />
      </div>
    </article>
  );
}
