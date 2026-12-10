"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import EpisodeArt from "@/components/EpisodeArt";
import { smallSectionHeading } from "@/components/ui/headings";
import { initials } from "@/lib/format";
import { activityAnchor } from "@/lib/friends/feed";
import { episodeHref, profileHref, seasonHref, showHref } from "@/lib/routes";
import ClampedText from "@/components/ClampedText";
import ActivityGlyphs from "@/components/ActivityGlyphs";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { Poster } from "@/components/ui/Poster";
import type { ActivityItem, ActivityNote } from "@/lib/friends/server";
import NoteLike from "@/components/NoteLike";
import { useNoteReplies } from "@/components/NoteReplies";

/**
 * /activity: what the people you follow on tvlog have logged, as a feed of
 * its own (not the home row's cards stacked). Grouped by day ("Today",
 * "Yesterday", then dates; the viewer's timezone, so drawn after mount),
 * and within a day by person: "who" leads (small avatar + name, a link to
 * their profile), then "what", one row per item in the History rows'
 * shape: the episode's still, the show, and "S1E4 · Episode title" (opens
 * the episode) or, for a run, "S1 · 3 eps" (opens the season). Today's rows
 * say how long ago on the right; under a dated heading nothing is needed.
 * 30 items a page ("Load more"); the index keeps 30 days, hence the end
 * line. Items render through a kind switch (only "log" today) so other
 * events can join later.
 */
export default function ActivityFeed({
  initial,
  initialCursor,
  viewer,
}: {
  initial: ActivityItem[];
  initialCursor: string | null;
  // The signed-in viewer (the notes' hearts).
  viewer: string;
}) {
  const [items, setItems] = useState(initial);
  const [cursor, setCursor] = useState(initialCursor);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);
  // Arriving from a home card (/activity#<entry>): that entry, in view
  // below the title, briefly highlighted (no animation with reduced
  // motion). It is always in the first page (the home row shows the newest
  // ten items); otherwise the page just starts at the top.
  const [target, setTarget] = useState<string | null>(null);
  const arrived = useRef(false);
  useEffect(() => {
    if (now === null || arrived.current) return;
    arrived.current = true;
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    setTarget(id);
    const t = setTimeout(() => setTarget(null), 1600);
    return () => clearTimeout(t);
  }, [now]);

  async function more() {
    if (!cursor) return;
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/activity?cursor=${encodeURIComponent(cursor)}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { items?: ActivityItem[]; cursor?: string };
      setItems((have) => [...have, ...(body.items ?? [])]);
      setCursor(body.cursor ?? null);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  if (now === null) return <ActivitySkeleton />;
  const days = groupByDay(items, now);

  return (
    <>
      {days.map((day) => (
        <section key={day.key} className="mt-7 first:mt-0" aria-labelledby={`day-${day.key}`}>
          <h2 id={`day-${day.key}`} className={smallSectionHeading}>
            {day.label}
          </h2>
          {day.runs.map((run) => (
            <div key={run.key} className="mt-1">
              <Person item={run.items[0]} />
              <ul className="mt-1">
                {run.items.map((it, i) => (
                  <li
                    key={`${it.key}-${i}`}
                    id={activityAnchor(it.key)}
                    className={`-mx-2 scroll-mt-24 rounded-md px-2 ${target === activityAnchor(it.key) ? "bg-white/10" : "bg-transparent motion-safe:transition-colors motion-safe:duration-1000"}`}
                  >
                    {it.kind === "log" ? (
                      <>
                        <LogRow it={it} ago={day.today ? ago(it.createdMs, now) : null} />
                        {it.notes.length > 0 && <Notes it={it} viewer={viewer} />}
                      </>
                    ) : (
                      <EventRow it={it} ago={day.today ? ago(it.createdMs, now) : null} />
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </section>
      ))}
      <div className="mt-8">
        {cursor ? (
          <>
            <button
              type="button"
              onClick={() => void more()}
              disabled={loading}
              className="flex min-h-11 w-full items-center justify-center rounded-full border border-gray-800 bg-surface text-sm font-medium text-gray-200 transition-colors hover:bg-gray-800 disabled:opacity-60"
            >
              {loading ? "Loading…" : "Load more"}
            </button>
            {failed && <p role="status" className="mt-3 text-center text-sm text-gray-500">Couldn’t load more. Try again.</p>}
          </>
        ) : (
          <p className="text-center text-sm text-gray-600" data-activity-end>
            That’s the last 30 days.
          </p>
        )}
      </div>
    </>
  );
}

// --- grouping -----------------------------------------------------------------

interface Day {
  key: string;
  label: string;
  today: boolean;
  // Consecutive items by the same person: one person line each.
  runs: { key: string; items: ActivityItem[] }[];
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function groupByDay(items: ActivityItem[], now: number): Day[] {
  const today = dayKey(new Date(now));
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  const yesterday = dayKey(y);
  const thisYear = new Date(now).getFullYear();
  const days: Day[] = [];
  for (const it of items) {
    const d = new Date(it.createdMs);
    const key = dayKey(d);
    let day = days[days.length - 1];
    if (!day || day.key !== key) {
      const label =
        key === today
          ? "Today"
          : key === yesterday
            ? "Yesterday"
            : d.toLocaleDateString("en-US", {
                weekday: "short",
                month: "short",
                day: "numeric",
                ...(d.getFullYear() !== thisYear ? { year: "numeric" } : {}),
              });
      day = { key, label, today: key === today, runs: [] };
      days.push(day);
    }
    const run = day.runs[day.runs.length - 1];
    if (run && run.items[0].did === it.did) run.items.push(it);
    else day.runs.push({ key: `${it.did}-${it.createdMs}`, items: [it] });
  }
  return days;
}

function ago(ms: number, now: number): string {
  const minutes = Math.max(0, Math.round((now - ms) / 60000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 60)}h`;
}

// --- rows -----------------------------------------------------------------------

function Person({ item }: { item: ActivityItem }) {
  return (
    <Link
      href={profileHref(item.handle ?? item.did)}
      prefetch={false}
      className="flex min-h-11 min-w-0 items-center gap-2 text-sm text-gray-300 hover:text-white"
    >
      <span className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#2a2a2a] text-[10px] font-semibold text-gray-300">
        {item.avatar ? (
          <Image src={item.avatar} alt="" fill sizes="20px" loading="lazy" className="object-cover" />
        ) : (
          <span aria-hidden>{initials(item.name).slice(0, 1)}</span>
        )}
      </span>
      <span className="min-w-0 truncate font-medium">{item.name}</span>
    </Link>
  );
}

type LogItem = Extract<ActivityItem, { kind: "log" }>;
type EventItem = Exclude<ActivityItem, { kind: "log" }>;

function LogRow({ it, ago }: { it: LogItem; ago: string | null }) {
  const run = it.episodes > 1;
  const href = run ? seasonHref(it.tmdbId, it.season) : episodeHref(it.tmdbId, it.season, it.episode);
  const what = run
    ? `S${it.season} · ${it.episodes} eps`
    : `S${it.season}E${it.episode}${it.episodeTitle ? ` · ${it.episodeTitle}` : ""}`;
  return (
    <Link href={href} prefetch={false} className="flex min-h-14 items-center gap-3 py-1.5">
      <div className="w-24 shrink-0">
        <EpisodeArt stillUrl={it.stillUrl} backdropUrl={it.backdropUrl} posterUrl={it.posterUrl} sizes="96px" className="rounded" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={it.title}>
          {it.title}
        </p>
        <p className="flex items-center gap-1.5 text-xs text-gray-400" title={what}>
          <span className="min-w-0 truncate">{what}</span>
          {/* No note glyph here: the note (or its "Note" reveal) is right below. */}
          <ActivityGlyphs flags={{ ...it.flags, note: false }} />
        </p>
      </div>
      {ago && <span className="shrink-0 self-start pt-0.5 text-xs tabular-nums text-gray-500">{ago}</span>}
    </Link>
  );
}

/** What a favorite / Watchlist subject is: "Show", "Season 2", "S2E5 · Title". */
function subjectLine(sj: EventItem["subjects"][number]): string | null {
  if (sj.episode !== null) return `S${sj.season}E${sj.episode}${sj.episodeTitle ? ` · ${sj.episodeTitle}` : ""}`;
  if (sj.season !== null) return `Season ${sj.season}`;
  return null;
}

function subjectHref(sj: EventItem["subjects"][number]): string {
  if (sj.episode !== null && sj.season !== null) return episodeHref(sj.tmdbId, sj.season, sj.episode);
  if (sj.season !== null) return seasonHref(sj.tmdbId, sj.season);
  return showHref(sj.tmdbId);
}

/**
 * A favorite or a Watchlist add (Activity's other kinds): one subject in the
 * log rows' shape, with the quiet verb ("favorited" with a heart; "added to
 * watchlist"); several by one person in a day ("favorited 3") as a compact
 * row of small posters, each opening its show / season / episode.
 */
function EventRow({ it, ago }: { it: EventItem; ago: string | null }) {
  const fav = it.kind === "favorite";
  const verb = fav ? "favorited" : "added to watchlist";
  if (it.subjects.length === 1) {
    const sj = it.subjects[0];
    const line = subjectLine(sj);
    return (
      <Link href={subjectHref(sj)} prefetch={false} className="flex min-h-14 items-center gap-3 py-1.5">
        <div className="w-24 shrink-0">
          <EpisodeArt stillUrl={sj.stillUrl} backdropUrl={sj.backdropUrl} posterUrl={sj.posterUrl} sizes="96px" className="rounded" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={sj.title}>
            {sj.title}
          </p>
          <p className="flex items-center gap-1 text-xs text-gray-400">
            {fav && <HeartIcon filled className="h-3 w-3 shrink-0 text-gray-500" />}
            <span className="min-w-0 truncate">{line ? `${line} · ${verb}` : verb}</span>
          </p>
        </div>
        {ago && <span className="shrink-0 self-start pt-0.5 text-xs tabular-nums text-gray-500">{ago}</span>}
      </Link>
    );
  }
  return (
    <div className="py-1.5">
      <p className="flex items-center gap-1 text-xs text-gray-400">
        {fav && <HeartIcon filled className="h-3 w-3 shrink-0 text-gray-500" />}
        <span>
          {fav ? `favorited ${it.subjects.length}` : `added ${it.subjects.length} to watchlist`}
        </span>
        {ago && <span className="ml-auto text-xs tabular-nums text-gray-500">{ago}</span>}
      </p>
      <ul className="mt-1.5 flex gap-2">
        {it.subjects.map((sj) => (
          <li key={`${sj.tmdbId}-${sj.season}-${sj.episode}`} className="w-14 shrink-0">
            <Link href={subjectHref(sj)} prefetch={false} aria-label={[sj.title, subjectLine(sj)].filter(Boolean).join(", ")}>
              <Poster url={sj.posterUrl} sizes="56px" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

// --- notes ----------------------------------------------------------------------

/**
 * An item's notes: public ones, and friends-only ones by mutuals (a quiet
 * "Friends"). No spoilers: a note on an episode the viewer hasn't logged
 * stays behind a quiet "Note" until tapped. A run ("3 eps") shows "2 notes",
 * which opens them, each labelled with its episode, by the same rule.
 */
// Notes sit full width under their entry row, from the still's left edge.
function Notes({ it, viewer }: { it: LogItem; viewer: string }) {
  const [open, setOpen] = useState(false);
  if (it.episodes <= 1) return <NoteBody note={it.notes[0]} label={null} author={it.did} viewer={viewer} />;
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={`-mt-1 mb-1 py-1 text-xs font-medium text-gray-400 hover:text-gray-200`}
      >
        {it.notes.length === 1 ? "1 note" : `${it.notes.length} notes`}
      </button>
    );
  }
  return (
    <div className="mb-1">
      {[...it.notes].sort((a, b) => a.season - b.season || a.episode - b.episode).map((n) => (
        <NoteBody key={`${n.season}-${n.episode}`} note={n} label={`S${n.season}E${n.episode}`} author={it.did} viewer={viewer} />
      ))}
    </div>
  );
}

function NoteBody({ note, label, author, viewer }: { note: ActivityNote; label: string | null; author: string; viewer: string }) {
  const [shown, setShown] = useState(note.watched);
  const meta = [label, note.friends ? "Friends" : null].filter(Boolean).join(" · ");
  // Replies only once the note is shown (the "Note" reveal gates them too).
  const replies = useNoteReplies(
    viewer
      ? {
          author,
          rkey: note.rkey,
          audience: note.friends ? "friends" : "public",
          count: note.replyCount,
          viewer,
          label: `S${note.season}E${note.episode}`,
        }
      : null,
  );
  return (
    <div className="mb-2">
      {meta && <p className="text-xs text-gray-600">{meta}</p>}
      {shown ? (
        // The heart sits right of the text, level with its first line; only
        // once the note is shown (a hidden note can't be liked unread).
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <ClampedText text={note.text} />
          </div>
          {viewer && (
            <div className="flex">
              {replies.button}
              <NoteLike
                author={author}
                rkey={note.rkey}
                audience={note.friends ? "friends" : "public"}
                view={note.like}
                viewer={viewer}
                label={`S${note.season}E${note.episode}`}
              />
            </div>
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setShown(true)}
          className="py-1 text-xs font-medium text-gray-400 hover:text-gray-200"
          aria-label="Show note (you haven't logged this episode)"
        >
          Note
        </button>
      )}
      {shown && replies.thread}
    </div>
  );
}

function ActivitySkeleton() {
  return (
    <div aria-hidden className="animate-pulse">
      <div className="h-3 w-16 rounded bg-raised" />
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="mt-4">
          <div className="flex items-center gap-2">
            <div className="h-5 w-5 rounded-full bg-raised" />
            <div className="h-3 w-24 rounded bg-raised" />
          </div>
          <div className="mt-2 flex items-center gap-3">
            <div className="aspect-video w-24 rounded bg-raised" />
            <div className="flex-1">
              <div className="h-3.5 w-3/5 rounded bg-raised" />
              <div className="mt-1.5 h-3 w-2/5 rounded bg-raised" />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
