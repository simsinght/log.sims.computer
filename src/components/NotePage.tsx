"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import TmdbImage from "@/components/ui/TmdbImage";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { refreshOnReturn } from "@/components/RouterSettle";
import NoteLike from "@/components/NoteLike";
import ShareButton from "@/components/ShareButton";
import { NoteEditor } from "@/components/DiaryNotes";
import LogDialog from "@/components/LogDialog";
import { useNoteChoice } from "@/components/NoteVisibility";
import { NoteThread } from "@/components/NoteReplies";
import { noteControlsEnd } from "@/components/ui/noteControls";
import { initials } from "@/lib/format";
import { formatCoarse } from "@/lib/watchDate";
import { episodeHref, noteHref, personTagHistoryHref, profileHref, seasonHref, showHref, tagHistoryHref } from "@/lib/routes";
import type { NotePageData } from "@/lib/notePage";
import { isOwnTag } from "@/lib/tags";
import { shownEpisodeTitle } from "@/lib/episodeTitle";
import { seasonRepeatsShow } from "@/lib/seasonTitle";

/**
 * /note/<author>/<rkey>, the one place a note is acted on, headed like a
 * review: the episode's still full bleed at the top, then who wrote it,
 * what it is on (the show small, the episode large; each a link) and when
 * it was watched ("Friends" or "Private" once), with the show's poster at
 * the right; then the text in reading type, then Edit (your own: the log
 * sheet, opened on this log, as everywhere a log is edited; a season or show
 * note, which the sheet doesn't take, an inline editor) and the heart, the replies
 * and the composer (NoteThread) on a public or friends-only note. On your
 * own note, "Edit" opens the same editor the note rows used to (text,
 * Public / Friends / Private, "Delete note", and the same sign-in-again
 * line); deleting goes back where you came from. A private note has no
 * likes or replies.
 */
export default function NoteView({ note, viewer }: { note: NotePageData; viewer: string }) {
  const router = useRouter();
  // Your own episode note is edited in the log sheet (LogDialog, opened on
  // this log); a season or show note, which that sheet doesn't edit, inline.
  const [editing, setEditing] = useState(false);
  const [sheet, setSheet] = useState(false);
  // Asked now so the editor opens with its visibility line in place.
  useNoteChoice();
  // A Popfeed-sourced note is read only: no heart, replies or edit.
  const social = note.audience !== "private" && !note.readOnly;
  const ep = note.season !== null && note.episode !== null ? `S${note.season}E${note.episode}` : null;
  const label = ep ?? note.title ?? "this show";
  const epHref =
    note.season !== null && note.episode !== null ? episodeHref(note.tmdbId, note.season, note.episode) : showHref(note.tmdbId);
  const home = note.audience === "friends" ? "Friends" : note.audience === "private" ? "Private" : null;
  // Share: a public or friends-only note (anyone who can read it here; the
  // link opens for whoever may read it, and is the ordinary 404 for anyone
  // else). Never a private note. The payload is the link and a short title,
  // no note text.
  const shareable = note.audience !== "private";
  const shareTitle = `${note.author.name} on ${note.title ?? "tvlog"}${ep ? ` ${ep}` : ""}`;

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
      <NoteHead note={note} home={home} />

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
          {/* The log's tags, with the note: yours link to your History by
              tag; someone else's (from their public log) to their history
              by tag when it has filters (by DID: an unverified handle may
              not resolve), else they are plain labels. */}
          <NoteTags
            tags={note.tags}
            hrefFor={
              note.tagLinks === "own"
                ? tagHistoryHref
                : note.tagLinks === "person"
                  ? (t) => personTagHistoryHref(note.author.did, t)
                  : null
            }
          />
          <div className="mt-3 flex items-center">
            {/* Its author flagged it as containing spoilers: a quiet word, nothing hidden. */}
            {note.spoiler && (
              <span className="text-sm text-gray-500" data-note-spoiler>
                Spoilers
              </span>
            )}
            {note.own && !note.readOnly && (
              <button
                type="button"
                onClick={() => (ep ? setSheet(true) : setEditing(true))}
                aria-label={`Edit note for ${label}`}
                // As tall as the heart beside it (44px to tap, no taller in the
                // row), so the replies start as close below.
                className="-my-3 -ml-2 min-h-11 px-2 text-sm font-medium text-gray-400 transition-colors hover:text-white"
                data-note-edit
              >
                Edit
              </button>
            )}
            {/* The heart, at the right: a reader can always tap it; on your
                own note it shows only once someone has liked it (with who).
                Nothing else here: the pinned "Reply…" box is how to reply. */}
            <div className="ml-auto flex items-center">
            {social && note.like && (note.like.canLike || (note.like.canList && (note.like.count ?? 0) > 0)) && (
              <div className={noteControlsEnd}>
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
            {/* Share the note's link (the share sheet, else "Link copied"):
                the profile header's control, 44px to tap. */}
            {shareable && (
              <ShareButton
                title={shareTitle}
                path={noteHref(note.author.did, note.rkey)}
                label="Share note"
                className="-my-3 -mr-[11px] ml-2 p-[11px]"
              />
            )}
            </div>
          </div>
        </>
      )}
      {social && (
        <div className={`mt-3 border-t border-gray-800/70 ${editing ? "hidden" : ""}`}>
          <NoteThread
            author={note.author.did}
            rkey={note.rkey}
            audience={note.audience === "friends" ? "friends" : "public"}
            viewer={viewer}
            label={label}
            initial={note.replies}
            partial={note.partial}
          />
        </div>
      )}
      {sheet && ep && note.season !== null && note.episode !== null && (
        <LogDialog
          target={{
            tmdbId: note.tmdbId,
            mediaType: "tv",
            title: note.title ?? "",
            year: null,
            season: note.season,
            episode: note.episode,
            ...(note.episodeTitle ? { episodeName: note.episodeTitle } : {}),
          }}
          editRkey={note.rkey}
          refreshAfter={false}
          onClose={() => setSheet(false)}
          onEdited={({ deleted, noteRemoved }) => {
            // The note (or the whole log) is gone: back where you came from.
            // Otherwise this page shows the new text, tags, date and home.
            if (deleted || noteRemoved) leave();
            else router.refresh();
          }}
        />
      )}
    </article>
  );
}


export interface NoteHeadData {
  author: { did: string; name: string; handle: string | null; avatar: string | null };
  tmdbId: number;
  title: string | null;
  episodeTitle: string | null;
  season: number | null;
  episode: number | null;
  /** TMDB's name for the note's season ("Season 2", "Specials", "Book Two: Earth"), when it answered. */
  seasonName?: string | null;
  watchedAt: string | null;
  precision: "day" | "month" | "year" | null;
  rewatch: boolean;
  stillUrl: string | null;
  posterUrl: string | null;
}

/**
 * A season's name on the note page: TMDB's ("Specials", "Book Two: Earth"),
 * else "Season 2" ("Specials" for season 0). A name that is just the show's
 * title again ("Show", "Show 2", the season page's showAndSeason test) would
 * repeat the small line above it, so it reads "Season 2" instead.
 */
export function noteSeasonName(showTitle: string | null, season: number, seasonName?: string | null): string {
  const plain = season === 0 ? "Specials" : `Season ${season}`;
  const name = seasonName?.trim();
  if (!name) return plain;
  return showTitle && seasonRepeatsShow(showTitle, name) ? plain : name;
}

/**
 * The note page's head: the still full bleed, then who wrote it, what it is
 * on and when it was watched, with the poster at the right. Shared by the
 * signed-in page and the signed-out read-only one (src/app/preview).
 */
export function NoteHead({ note, home }: { note: NoteHeadData; home: string | null }) {
  const ep = note.season !== null && note.episode !== null ? `S${note.season}E${note.episode}` : null;
  const epHref =
    note.season !== null && note.episode !== null ? episodeHref(note.tmdbId, note.season, note.episode) : showHref(note.tmdbId);
  const watched = note.rewatch || hasWatchDate(note.watchedAt);
  const show = note.title ?? "Show";
  const season = note.season !== null ? noteSeasonName(note.title, note.season, note.seasonName) : null;
  // The episode's own name, or null for none or TMDB's stand-in ("Episode 5").
  const epName = ep ? shownEpisodeTitle(note.episodeTitle, note.episode) : null;
  // The small line's second part: an episode's code under its name, else
  // (a stand-in name) its season, so "S1E5" and "Episode 5" don't both say 5.
  const context =
    ep && note.season !== null
      ? epName
        ? { text: ep, href: epHref, code: true }
        : { text: season as string, href: seasonHref(note.tmdbId, note.season), code: false }
      : null;
  return (
    <>
      {/* The episode's still (else the show's backdrop), full bleed at the
          top and under the header on a phone, as the episode page does;
          its box is fixed (16:9), so nothing moves when it loads. Fades into
          the page at its bottom edge. No image: none, and the block below
          simply starts at the top. */}
      {note.stillUrl && (
        <div className="hero-under-header relative -mx-4 aspect-video overflow-hidden sm:mx-0 sm:rounded-lg" data-note-art>
          <TmdbImage src={note.stillUrl} art="wide" priority sizes="(min-width: 672px) 672px, 100vw" className="object-cover" />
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

          {/* What it is on, each thing once: the bold title is the most
              specific thing the note is about, the small grey line above it
              the context (each part a link).
               - an episode: "The Hunting Wives · S2E2", the episode's name;
                 with only TMDB's stand-in name ("Episode 2"), "The Hunting
                 Wives · Season 2" and "Episode 2", so the number is said once;
               - a season: "The Hunting Wives", then the season's name
                 ("Season 2", "Specials", or its own: "Book Two: Earth"), as
                 the season page heads itself;
               - the show: its title alone, no small line.
              One notch above the note's 17px reading type, so a long name
              sits easily beside the poster. */}
          {note.season !== null && (
            <p className="mt-3 text-sm text-gray-400">
              <Link href={showHref(note.tmdbId)} prefetch={false} className="transition-colors hover:text-gray-200">
                {show}
              </Link>
              {context && (
                <>
                  <span className="text-gray-600"> · </span>
                  <Link
                    href={context.href}
                    prefetch={false}
                    className={`${context.code ? "tabular-nums " : ""}transition-colors hover:text-gray-200`}
                    {...(context.code ? { "data-note-episode-code": "" } : {})}
                  >
                    {context.text}
                  </Link>
                </>
              )}
            </p>
          )}
          <h1 className={`${note.season !== null ? "mt-0.5" : "mt-3"} break-words text-xl font-bold leading-snug tracking-tight`}>
            {ep ? (
              <Link href={epHref} prefetch={false} className="transition-colors hover:text-gray-300" data-note-episode>
                {epName ?? `Episode ${note.episode}`}
              </Link>
            ) : note.season !== null ? (
              <Link href={seasonHref(note.tmdbId, note.season)} prefetch={false} className="transition-colors hover:text-gray-300" data-note-season>
                {season}
              </Link>
            ) : (
              <Link href={showHref(note.tmdbId)} prefetch={false} className="transition-colors hover:text-gray-300">
                {show}
              </Link>
            )}
          </h1>

          {/* "Watched <date>", "Rewatched" and the note's home, as far as
              each says something: a bare "Watched" (no date, not a rewatch,
              as a Popfeed note without a linked log's day) is left out, and
              with nothing left the line isn't drawn at all. */}
          {(watched || home) && (
            <p className="mt-2 text-sm text-gray-500" data-note-watched>
              {watched && <WatchedLine iso={note.watchedAt} precision={note.precision} rewatch={note.rewatch} />}
              {watched && home && <span className="text-gray-600"> · </span>}
              {home && <span data-note-home>{home}</span>}
            </p>
          )}
        </div>

        {note.posterUrl && (
          <Link
            href={showHref(note.tmdbId)}
            prefetch={false}
            aria-label={note.title ?? "Show"}
            className="relative mt-1 aspect-[2/3] w-[26%] max-w-[120px] shrink-0 overflow-hidden rounded-md bg-raised ring-1 ring-white/10"
            data-note-poster
          >
            <TmdbImage src={note.posterUrl} art="poster" sizes="120px" className="object-cover" />
          </Link>
        )}
      </div>

    </>
  );
}

/**
 * The log's tags as luggage tags: each a small label with a pointed, punched
 * left end (.note-tag in globals.css), wrapping to more lines when there are
 * many. Each links to that tag's watches (`hrefFor`: your History, or the
 * author's history, filtered by it); with no `hrefFor`, plain labels.
 */
export function NoteTags({ tags, hrefFor }: { tags?: string[]; hrefFor: ((tag: string) => string) | null }) {
  const own = (tags ?? []).filter(isOwnTag);
  if (own.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Tags" data-note-tags>
      {own.map((t) => (
        <li key={t} className="min-w-0 max-w-full">
          {/* The link's padding, taken back by the margin, makes a ~40px tap
              target without changing the tag's look. */}
          {hrefFor ? (
            <Link href={hrefFor(t)} className="note-tag-link -my-2 block max-w-full py-2" data-note-tag-link>
              <span className="note-tag">{t}</span>
            </Link>
          ) : (
            <span className="block max-w-full py-0">
              <span className="note-tag">{t}</span>
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Whether WatchedLine has a date to show after "Watched" (the same test its format makes). */
function hasWatchDate(iso: string | null): boolean {
  return !!iso && !Number.isNaN(new Date(iso).getTime());
}

/**
 * "Watched Dec 11, 2026" / "Rewatched …", as much as the log knows: a
 * month ("Watched December 2026"), a year ("Watched 2026"), or nothing
 * ("Rewatched"; NoteHead leaves a bare "Watched" out). A month or year is
 * read without a timezone (coarsePeriod), so the server's render is already final; a day is placed in the viewer's
 * timezone once mounted (the server renders UTC first, as WatchDate does).
 */
export function WatchedLine({ iso, precision, rewatch }: { iso: string | null; precision: "day" | "month" | "year" | null; rewatch: boolean }) {
  const format = (timeZone?: string) => {
    const d = iso ? new Date(iso) : null;
    if (!iso || !d || Number.isNaN(d.getTime())) return "";
    if (precision === "year" || precision === "month") return formatCoarse(iso, precision, "long");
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
