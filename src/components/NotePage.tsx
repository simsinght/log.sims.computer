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
import { initials } from "@/lib/format";
import { episodeHref, profileHref, seasonHref, showHref } from "@/lib/routes";
import type { NotePageData } from "@/lib/notePage";
import { isOwnTag } from "@/lib/tags";

/**
 * /note/<author>/<rkey>, the one place a note is acted on, headed like a
 * review: the episode's still full bleed at the top, then who wrote it,
 * what it is on (the show small, the episode large; each a link) and when
 * it was watched ("Friends" or "Private" once), with the show's poster at
 * the right; then the text in reading type, then its heart and reply count, the replies
 * and the composer (NoteThread) on a public or friends-only note. On your
 * own note, "Edit" opens the same editor the note rows used to (text,
 * Public / Friends / Private, "Delete note", and the same sign-in-again
 * line); deleting goes back where you came from. A private note has no
 * likes or replies.
 */
export default function NoteView({ note, viewer }: { note: NotePageData; viewer: string }) {
  const router = useRouter();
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
      {/* The episode's still (else the show's backdrop), full bleed at the
          top and under the header on a phone, as the episode page does;
          its box is fixed (16:9), so nothing moves when it loads. Fades into
          the page at its bottom edge. No image: none, and the block below
          simply starts at the top. */}
      {note.stillUrl && (
        <div className="hero-under-header relative -mx-4 aspect-video overflow-hidden sm:mx-0 sm:rounded-lg" data-note-art>
          <Image src={note.stillUrl} alt="" fill priority sizes="(min-width: 672px) 672px, 100vw" className="object-cover" />
          <div aria-hidden className="absolute inset-x-0 bottom-0 h-2/3 bg-gradient-to-t from-background via-background/60 to-transparent" />
        </div>
      )}

      {/* Who, what and when on the left; the show's (or season's) poster on
          the right, top-aligned with the author. */}
      <div className={`flex items-start gap-4 ${note.stillUrl ? "-mt-10 relative" : "pt-6 sm:pt-8"}`}>
        <div className="min-w-0 flex-1">
          <Link
            href={profileHref(note.author.handle ?? note.author.did)}
            prefetch={false}
            className="inline-flex max-w-full items-center gap-2 text-sm text-gray-200 transition-colors hover:text-white"
          >
            <span className="relative inline-flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-[11px] font-semibold text-gray-300">
              {note.author.avatar ? (
                <Image src={note.author.avatar} alt="" fill sizes="24px" className="object-cover" />
              ) : (
                <span aria-hidden>{initials(note.author.name).slice(0, 1)}</span>
              )}
            </span>
            <span className="min-w-0 truncate font-medium">{note.author.name}</span>
          </Link>

          {/* What it is on, as the episode page heads itself: the show (a
              link) small, the episode large with "S2E4" its quiet prefix. A
              note on a season or the whole show: the show is the title. */}
          {ep ? (
            <>
              <p className="mt-3 text-sm text-gray-400">
                <Link href={showHref(note.tmdbId)} prefetch={false} className="transition-colors hover:text-gray-200">
                  {note.title ?? "Show"}
                </Link>
              </p>
              <h1 className="mt-0.5 break-words text-2xl font-bold leading-tight tracking-tight">
                <Link href={epHref} prefetch={false} className="transition-colors hover:text-gray-300" data-note-episode>
                  <span className="font-semibold text-gray-500">{ep}</span>
                  {note.episodeTitle && <span> · {note.episodeTitle}</span>}
                </Link>
              </h1>
            </>
          ) : (
            <>
              <h1 className="mt-3 break-words text-2xl font-bold leading-tight tracking-tight">
                <Link href={showHref(note.tmdbId)} prefetch={false} className="transition-colors hover:text-gray-300">
                  {note.title ?? "Show"}
                </Link>
              </h1>
              {note.season !== null && (
                <p className="mt-0.5 text-sm">
                  <Link href={seasonHref(note.tmdbId, note.season)} prefetch={false} className="text-gray-400 transition-colors hover:text-gray-200">
                    Season {note.season}
                  </Link>
                </p>
              )}
            </>
          )}

          <p className="mt-2 text-sm text-gray-500" data-note-watched>
            <WatchedLine iso={note.watchedAt} precision={note.precision} rewatch={note.rewatch} />
            {home && <span className="text-gray-600"> · </span>}
            {home && <span data-note-home>{home}</span>}
          </p>
        </div>

        {note.posterUrl && (
          <Link
            href={showHref(note.tmdbId)}
            prefetch={false}
            aria-label={note.title ?? "Show"}
            className="relative mt-1 aspect-[2/3] w-[26%] max-w-[120px] shrink-0 overflow-hidden rounded-md bg-raised ring-1 ring-white/10"
            data-note-poster
          >
            <Image src={note.posterUrl} alt="" fill sizes="120px" className="object-cover" />
          </Link>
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
          {/* The note itself, in reading type, its paragraphs kept. */}
          <div className="mt-5 space-y-4 break-words text-[17px] leading-relaxed text-gray-100" data-note-text>
            {note.text.split(/\n\s*\n/).map((para, i) => (
              <p key={i} className="whitespace-pre-wrap">
                {para}
              </p>
            ))}
          </div>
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

/**
 * "Watched Dec 11, 2026" / "Rewatched …", as much as the log knows: a
 * month ("Watched December 2026"), a year ("Watched 2026"), or nothing
 * ("Watched"). The day is placed in the viewer's timezone once mounted (the
 * server renders UTC first, as WatchDate does).
 */
function WatchedLine({ iso, precision, rewatch }: { iso: string | null; precision: "day" | "month" | "year" | null; rewatch: boolean }) {
  const format = (timeZone?: string) => {
    const d = iso ? new Date(iso) : null;
    if (!d || Number.isNaN(d.getTime())) return "";
    // A coarse date is stored as its period's local start (src/lib/watchDate.ts),
    // so it is read in the viewer's zone, as everywhere else.
    if (precision === "year") return String(timeZone ? Number(d.toLocaleDateString("en-US", { year: "numeric", timeZone })) : d.getFullYear());
    if (precision === "month") return d.toLocaleDateString("en-US", { month: "long", year: "numeric", ...(timeZone ? { timeZone } : {}) });
    return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", ...(timeZone ? { timeZone } : {}) });
  };
  const [when, setWhen] = useState(() => format("UTC"));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setWhen(format()), [iso, precision]);
  return (
    <span>
      {rewatch ? "Rewatched" : "Watched"}
      {when && ` ${when}`}
    </span>
  );
}
