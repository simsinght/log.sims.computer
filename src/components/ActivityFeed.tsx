"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import EpisodeArt from "@/components/EpisodeArt";
import { smallSectionHeading } from "@/components/ui/headings";
import { initials } from "@/lib/format";
import { activityAnchor, activityUnits, seasonsLabel, type ActivityUnit, type StripCard } from "@/lib/friends/feed";
import { episodeHref, noteHref, profileHref, seasonHref, showHref } from "@/lib/routes";
import NoteText from "@/components/NoteText";
import ActivityGlyphs from "@/components/ActivityGlyphs";
import { useClientRender } from "@/lib/client/useClientRender";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { Poster } from "@/components/ui/Poster";
import {
  POSTER_ROW_STILL_POSTER_WIDTH,
  POSTER_ROW_STILL_SIZES,
  POSTER_ROW_STILL_WIDTH,
  PosterRow,
  type PosterRowItem,
} from "@/components/PosterRow";
import type { ActivityItem, ActivityNote } from "@/lib/friends/server";

/**
 * /activity: what the people you follow on tvlog have logged, as a feed of
 * its own (not the home row's cards stacked). Grouped by day ("Today",
 * "Yesterday", then dates; the viewer's timezone, so drawn after mount),
 * and within a day by person: "who" leads (small avatar + name, a link to
 * their profile), then "what", one unit per show (feed.ts activityUnits):
 * a heading ("Severance · 5 episodes", "The Last of Us · Season 2 and 4
 * episodes", "Chernobyl · Finished"; the title opens the show) over a strip
 * of the home rows' cards, newest first: episode stills (146×82, "S2E5" and
 * the title, opening the episode) and, for whole finished seasons or a
 * finished show, portrait posters of the same height ("Season 2", "Seasons
 * 1–3", "Finished"). A single episode is one still with the show, the
 * episode and the time beside it (SINGLE_AS_STRIP for the heading + one-card
 * form). Notes are listed in full under their unit. Today's units say how
 * long ago on the right; under a dated heading nothing is needed. 30 items a
 * page ("Load more"; a run that continues on the next page joins its strip);
 * the index keeps 30 days, hence the end line. Nothing is folded away.
 */

/** A single-episode unit as a heading + one-card strip instead of a still with its text beside it. */
export const SINGLE_AS_STRIP = false;
export default function ActivityFeed({
  initial,
  initialCursor,
  singleAsStrip = SINGLE_AS_STRIP,
}: {
  initial: ActivityItem[];
  initialCursor: string | null;
  singleAsStrip?: boolean;
}) {
  const [items, setItems] = useState(initial);
  const [cursor, setCursor] = useState(initialCursor);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // The clock for relative times: after hydration on a page load (the
  // server's render has none), at once when navigated to, so a tapped feed
  // arrives whole rather than as a skeleton for a frame.
  const clientRender = useClientRender();
  const [now, setNow] = useState<number | null>(() => (clientRender ? Date.now() : null));
  useEffect(() => setNow((n) => n ?? Date.now()), []);
  // Arriving from a home card (/activity#<entry>): that entry's card, in
  // view below the title and across its strip, briefly highlighted (no
  // animation with reduced motion). It is always in the first page (the
  // home row shows the newest ten items); otherwise the page just starts at
  // the top. A log inside a season / "Finished" card lands on that card.
  const [target, setTarget] = useState<string | null>(null);
  const arrived = useRef(false);
  useEffect(() => {
    if (now === null || arrived.current) return;
    arrived.current = true;
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    const el = document.getElementById(id);
    if (!el) return;
    // A season / "Finished" card's other logs are empty spans inside it.
    const card = el.tagName === "SPAN" && el.parentElement ? el.parentElement : el;
    card.scrollIntoView({ block: "center", inline: "center" });
    setTarget(card.id || id);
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
              <div className="mt-1">
                {activityUnits(run.items).map((unit) => (
                  <Unit key={unit.key} unit={unit} ago={day.today ? (ms: number) => ago(ms, now) : null} target={target} singleAsStrip={singleAsStrip} />
                ))}
              </div>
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

/** The arrival highlight (a home card's target), as the feed's rows have it. */
function highlight(on: boolean): string {
  return on ? "rounded-md bg-white/10" : "rounded-md bg-transparent motion-safe:transition-colors motion-safe:duration-1000";
}

/** A card's logs and its DOM ids: its first log's anchor is the card's id, the rest are spans inside it. */
function cardLogs(c: StripCard<ActivityItem>): LogItem[] {
  return (c.type === "episode" ? [c.log] : c.logs).filter((l): l is LogItem => l.kind === "log");
}

function anyFlags(logs: LogItem[]) {
  return {
    note: false,
    rewatch: logs.some((l) => l.flags.rewatch),
    heart: logs.some((l) => l.flags.heart),
  };
}

/** One strip card: an episode's still, or a season / show poster of the same height. */
function stripItem(c: StripCard<ActivityItem>, target: string | null, priority: boolean): PosterRowItem {
  const logs = cardLogs(c);
  const first = logs[0];
  const anchors = logs.map((l) => activityAnchor(l.key));
  const extra = (
    <>
      {anchors.slice(1).map((a) => (
        <span key={a} id={a} aria-hidden className="absolute left-0 top-0" />
      ))}
    </>
  );
  const base = {
    key: first.key,
    id: anchors[0],
    className: highlight(target !== null && anchors.includes(target)),
    overlay: extra,
  };
  if (c.type === "episode") {
    return {
      ...base,
      href: episodeHref(first.tmdbId, first.season, first.episode),
      posterUrl: first.posterUrl,
      stillUrl: first.stillUrl,
      backdropUrl: first.backdropUrl,
      label: `${first.title}, S${first.season}E${first.episode}${first.episodeTitle ? `, ${first.episodeTitle}` : ""}`,
      caption: (
        <span className="block">
          <span className="flex h-4 items-center gap-1 text-xs leading-4 text-gray-200">
            S{first.season}E{first.episode}
            <ActivityGlyphs flags={anyFlags([first])} />
          </span>
          <span className="block h-4 truncate text-xs leading-4 text-gray-500">{first.episodeTitle}</span>
        </span>
      ),
    };
  }
  const what = c.type === "show" ? "Finished" : seasonsLabel(c.from, c.to);
  const one = c.type === "seasons" && c.from === c.to;
  const poster = one ? (first.seasonPosterUrl ?? first.posterUrl) : first.posterUrl;
  return {
    ...base,
    href: one ? seasonHref(first.tmdbId, c.from) : showHref(first.tmdbId),
    posterUrl: poster,
    label: `${first.title}, ${what}`,
    width: POSTER_ROW_STILL_POSTER_WIDTH,
    art: (
      <Poster url={poster} sizes="55px" priority={priority} box="relative block aspect-[2/3] w-full overflow-hidden rounded-md bg-raised" fallback={null} />
    ),
    caption: (
      <span className="block">
        <span className="flex h-4 items-center gap-1 whitespace-nowrap text-xs leading-4 text-gray-200">
          {what}
          <ActivityGlyphs flags={anyFlags(logs)} />
        </span>
        <span className="block h-4" />
      </span>
    ),
  };
}

/** A person's unit: a run (heading + strip, or a single still with its text beside it) or an event row; then its notes. */
function Unit({
  unit,
  ago,
  target,
  singleAsStrip,
}: {
  unit: ActivityUnit<ActivityItem>;
  ago: ((ms: number) => string) | null;
  target: string | null;
  singleAsStrip: boolean;
}) {
  if (unit.type === "item") {
    const it = unit.item;
    if (it.kind === "log") return null;
    const id = activityAnchor(it.key);
    return (
      <div id={id} className={`-mx-2 scroll-mt-24 px-2 ${highlight(target === id)}`}>
        <EventRow it={it} ago={ago ? ago(it.createdMs) : null} />
      </div>
    );
  }
  const logs = unit.logs.filter((l): l is LogItem => l.kind === "log");
  const first = logs[0];
  const notes = logs.flatMap((l) => l.notes);
  const noteList = notes.length > 0 && (
    <div className="mt-1">
      {notes.map((n) => (
        <NoteBody key={n.rkey} note={n} label={logs.length > 1 ? `S${n.season}E${n.episode}` : null} author={first.did} />
      ))}
    </div>
  );
  if (logs.length === 1 && !singleAsStrip) {
    const id = activityAnchor(first.key);
    return (
      <div className="py-1.5">
        <div id={id} className={`-mx-2 scroll-mt-24 px-2 ${highlight(target === id)}`}>
          <SingleRow it={first} ago={ago ? ago(first.createdMs) : null} />
        </div>
        {noteList}
      </div>
    );
  }
  return (
    <div className="pb-2">
      <div className="flex min-h-11 items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm">
          <Link href={showHref(first.tmdbId)} prefetch={false} className="font-medium text-gray-100 hover:text-white">
            {first.title}
          </Link>
          <span className="text-gray-400"> · {unit.coverage}</span>
        </p>
        {ago && <span className="shrink-0 text-xs tabular-nums text-gray-500">{ago(first.createdMs)}</span>}
      </div>
      <PosterRow
        items={unit.cards.map((c, i) => stripItem(c, target, i < 2))}
        shape="still"
        eager={2}
        label={`${first.title}, ${unit.coverage}`}
      />
      {noteList}
    </div>
  );
}

/**
 * A single logged episode: the same 146×82 still as a strip card, the show,
 * "S1E4 · Episode title" and its marks beside it, vertically centred; opens
 * the episode.
 */
function SingleRow({ it, ago }: { it: LogItem; ago: string | null }) {
  const what = `S${it.season}E${it.episode}${it.episodeTitle ? ` · ${it.episodeTitle}` : ""}`;
  return (
    <Link href={episodeHref(it.tmdbId, it.season, it.episode)} prefetch={false} className="flex items-center gap-3">
      <div className={`${POSTER_ROW_STILL_WIDTH} shrink-0`}>
        <EpisodeArt stillUrl={it.stillUrl} backdropUrl={it.backdropUrl} posterUrl={it.posterUrl} sizes={POSTER_ROW_STILL_SIZES} className="rounded-md" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={it.title}>
          {it.title}
        </p>
        <p className="flex items-center gap-1.5 text-xs text-gray-400" title={what}>
          <span className="min-w-0 truncate">{what}</span>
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
      <Link href={subjectHref(sj)} prefetch={false} className="flex items-center gap-3 py-1.5">
        <div className={`${POSTER_ROW_STILL_WIDTH} shrink-0`}>
          <EpisodeArt stillUrl={sj.stillUrl} backdropUrl={sj.backdropUrl} posterUrl={sj.posterUrl} sizes={POSTER_ROW_STILL_SIZES} className="rounded-md" />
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
          <li key={`${sj.tmdbId}-${sj.season}-${sj.episode}`} className={`${POSTER_ROW_STILL_POSTER_WIDTH} shrink-0`}>
            <Link href={subjectHref(sj)} prefetch={false} aria-label={[sj.title, subjectLine(sj)].filter(Boolean).join(", ")}>
              <Poster url={sj.posterUrl} sizes="55px" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

// --- notes ----------------------------------------------------------------------

/**
 * A note (public, or friends-only by a mutual; where it is kept is said on
 * its page, not here), shown in full under its unit, clamped to four lines,
 * one link to its page (/note/<did>/<rkey>: its likes, replies and the
 * composer live there). In a run the episode heads it, quietly. No spoiler
 * gating (the owner's call: most notes aren't spoilers).
 */
function NoteBody({ note, label, author }: { note: ActivityNote; label: string | null; author: string }) {
  return (
    <Link
      href={noteHref(author, note.rkey)}
      prefetch={false}
      className="-mx-2 mb-1 block min-h-11 rounded-md px-2 py-1.5 press-row"
      data-note-row
    >
      {/* In a run, the episode heads its note, quietly. */}
      {label && <span className="block text-xs text-gray-500">{label}</span>}
      <NoteText text={note.text} />
    </Link>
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
