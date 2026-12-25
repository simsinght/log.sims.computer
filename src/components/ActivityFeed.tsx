"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { smallSectionHeading } from "@/components/ui/headings";
import { initials } from "@/lib/format";
import { BINGE_DRAWN, activityAnchor, activityUnits, cardHeart, favoriteCount, favoriteLabel, type ActivityUnit } from "@/lib/friends/feed";
import { episodeHref, noteHref, profileHref, seasonHref, showHref } from "@/lib/routes";
import NoteText from "@/components/NoteText";
import ActivityGlyphs from "@/components/ActivityGlyphs";
import { useClientRender } from "@/lib/client/useClientRender";
import { HeartIcon } from "@/components/ui/icons/HeartIcon";
import { BookmarkIcon } from "@/components/ui/icons/BookmarkIcon";
import BingeBadge from "@/components/BingeBadge";
import type { BingeLevel } from "@/lib/showStats";
import { Poster } from "@/components/ui/Poster";
import {
  POSTER_ROW_STILL_POSTER_WIDTH,
  PosterRow,
  type PosterRowItem,
} from "@/components/PosterRow";
import type { ActivityItem, ActivityNote } from "@/lib/friends/server";

/**
 * /activity: what the people you follow on tvlog have logged, as a feed of
 * its own (not the home row's cards stacked). Grouped by day ("Today",
 * "Yesterday", then dates; the viewer's timezone, so drawn after mount),
 * and within a day by person: "who" leads (small avatar + name, a link to
 * their profile), then "what", one unit per show run, per run of favorites
 * and per run of Watchlist adds (feed.ts activityUnits), all in one shape:
 * a heading (the show, the time on the right, then one line: "Finished
 * Season 2", "3 episodes", "S1E7 · Episode title", a heart and "favorited",
 * a bookmark and "added to watchlist"), then a horizontal strip of the home
 * rows' cards, every strip the same height: 146×82 episode stills ("S2E5"
 * and the title, newest first, opening the episode) and poster cards (the
 * finished season's or show's poster leading a run that finished it, a
 * favorited or watchlisted show), which scroll away with the rest. Notes are
 * listed in full under their unit. 30 items a page ("Load more"; a run that
 * continues on the next page joins its strip); the index keeps 30 days,
 * hence the end line. Nothing is folded away.
 */

/** The show's poster card also leads runs that finished nothing (else only finishing runs have one). */
export const UNFINISHED_POSTER = false;
/** How a run says what it finished: "a" "Finished Season 2", "b" "Season 2 finished" (a show: "Finished"). */
export const FINISHED_WORDING: "a" | "b" = "a";


export default function ActivityFeed({
  initial,
  initialCursor,
  posterForAll = UNFINISHED_POSTER,
  wording = FINISHED_WORDING,
  posterHeight = POSTER_HEIGHT,
  bingeDrawn = BINGE_DRAWN,
}: {
  bingeDrawn?: boolean;
  initial: ActivityItem[];
  initialCursor: string | null;
  posterForAll?: boolean;
  posterHeight?: PosterHeight;
  wording?: "a" | "b";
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
  // the top.
  const [target, setTarget] = useState<string | null>(null);
  const arrived = useRef(false);
  useEffect(() => {
    if (now === null || arrived.current) return;
    arrived.current = true;
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ block: "center", inline: "center" });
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
              <div className="mt-1">
                {activityUnits(run.items, wording).map((unit) => (
                  <Unit key={unit.key} unit={unit} ago={day.today ? (ms: number) => ago(ms, now) : null} target={target} posterForAll={posterForAll} posterHeight={posterHeight} bingeDrawn={bingeDrawn} />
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

/**
 * A strip's poster card (a finished season / show, a favorited or
 * watchlisted show): "card" is the full height of an episode card with its
 * caption (79×118), "still" the still's height (55×82) over an empty caption
 * band. Either way every strip on the page is the same height.
 */
export type PosterHeight = "card" | "still";
/** The default poster card height. */
export const POSTER_HEIGHT: PosterHeight = "card";

const POSTER_CARD = {
  card: { width: "w-[79px]", box: "relative block h-[118px] w-[79px] overflow-hidden rounded-md bg-raised", sizes: "79px" },
  still: { width: POSTER_ROW_STILL_POSTER_WIDTH, box: "relative block h-[82px] w-[55px] overflow-hidden rounded-md bg-raised", sizes: "55px" },
} as const;

/** An empty caption band (two text lines), so a card without a caption keeps the strip's height. */
const NO_CAPTION = <span aria-hidden className="block h-8" />;

function posterCard(o: {
  key: string;
  url: string | null;
  href: string;
  label: string;
  height: PosterHeight;
  id?: string;
  className?: string;
}): PosterRowItem {
  const c = POSTER_CARD[o.height];
  return {
    key: o.key,
    id: o.id,
    className: o.className,
    href: o.href,
    posterUrl: o.url,
    label: o.label,
    width: c.width,
    art: <Poster url={o.url} sizes={c.sizes} box={c.box} fallback={null} />,
    caption: o.height === "still" ? NO_CAPTION : undefined,
  };
}

/** An episode card: the 146×82 still, "S2E5" with its marks and the title under it; opens the episode. */
function episodeCard(o: {
  key: string;
  id?: string;
  className?: string;
  tmdbId: number;
  season: number;
  episode: number;
  title: string;
  episodeTitle: string | null;
  stillUrl: string | null;
  backdropUrl: string | null;
  posterUrl: string | null;
  flags?: LogItem["flags"];
}): PosterRowItem {
  return {
    key: o.key,
    id: o.id,
    className: o.className,
    href: episodeHref(o.tmdbId, o.season, o.episode),
    posterUrl: o.posterUrl,
    stillUrl: o.stillUrl,
    backdropUrl: o.backdropUrl,
    label: `${o.title}, S${o.season}E${o.episode}${o.episodeTitle ? `, ${o.episodeTitle}` : ""}`,
    caption: (
      <span className="block">
        <span className="flex h-4 items-center gap-1 text-xs leading-4 text-gray-200">
          S{o.season}E{o.episode}
          {o.flags && <ActivityGlyphs flags={{ ...o.flags, note: false }} />}
        </span>
        <span className="block h-4 truncate text-xs leading-4 text-gray-500">{o.episodeTitle}</span>
      </span>
    ),
  };
}

/**
 * Every unit's heading, the same everywhere: the title (the show; to its
 * page when it is one show) and the time on the right, then one descriptor
 * line ("Finished Season 2", "3 episodes", "S1E7 · Episode title", "favorited").
 */
function Heading({
  title,
  href,
  line,
  icon,
  favorited,
  favorites,
  binge = 0,
  bingeDrawn = BINGE_DRAWN,
  time,
}: {
  // A binge (unitBingeLevel): History's binge word after the line, " · binged".
  binge?: BingeLevel;
  bingeDrawn?: boolean;
  title: string;
  href: string | null;
  line: string;
  icon?: React.ReactNode;
  // A show / season favorite drawn into a run: "♥ favorited" after the title.
  favorited?: string | null;
  // Episode favorites drawn into a run: " · ♥ 1 favorite" after the line.
  favorites?: string | null;
  time: string | null;
}) {
  return (
    <div className="mb-2 flex items-start gap-2">
      <div className="min-w-0 flex-1">
        {/* The title truncates first; a favorite's mark and the time stay whole. */}
        <div className={`flex min-w-0 items-center gap-2 ${binge > 0 && bingeDrawn ? "relative z-10" : ""}`}>
          {href ? (
            <Link href={href} prefetch={false} className="block min-w-0 truncate text-sm font-medium leading-5 text-gray-100 hover:text-white">
              {title}
            </Link>
          ) : (
            <p className="min-w-0 truncate text-sm font-medium leading-5 text-gray-100">{title}</p>
          )}
          {favorited && (
            <span className="flex shrink-0 items-center gap-1 text-xs leading-4 text-gray-400">
              <HeartIcon filled className="h-3 w-3 shrink-0 text-gray-500" />
              {favorited}
            </span>
          )}
        </div>
        <p className="flex items-center gap-1 text-xs leading-4 text-gray-400">
          {icon}
          <span className="min-w-0 truncate">{line}</span>
          {/* The binge drawing leaves its line box (smoke and flames rise
              into the title's line, which stays on top; the kindling sits
              just under the baseline), so it is outside the truncating span
              and never wraps, as on History's pace line. */}
          {binge > 0 && (
            <span className="shrink-0 whitespace-nowrap">
              {"\u00b7 "}
              {bingeDrawn ? <BingeBadge level={binge} /> : "binged"}
            </span>
          )}
          {favorites && (
            <span className="min-w-0 truncate">
              {"\u00b7 "}
              <HeartIcon filled className="inline h-3 w-3 align-[-2px] text-gray-500" /> {favorites}
            </span>
          )}
        </p>
      </div>
      {time && <span className="shrink-0 pt-0.5 text-xs tabular-nums text-gray-500">{time}</span>}
    </div>
  );
}

/**
 * A person's unit, one shape for every kind: the heading, then a strip of
 * the home rows' cards (every strip the same height), then its notes. A
 * run: its episodes' 146×82 stills, newest first, led by the season's poster
 * (the show's) when it finished a season or the show (UNFINISHED_POSTER: the
 * show's poster leads every multi-episode run). Favorites and Watchlist adds
 * (consecutive ones grouped): an episode as its still, a show or season as
 * a poster card.
 */
function Unit({
  unit,
  ago,
  target,
  posterForAll,
  posterHeight,
  bingeDrawn,
}: {
  bingeDrawn: boolean;
  unit: ActivityUnit<ActivityItem>;
  ago: ((ms: number) => string) | null;
  target: string | null;
  posterForAll: boolean;
  posterHeight: PosterHeight;
}) {
  if (unit.type === "events") {
    const evs = unit.items.filter((e): e is EventItem => e.kind !== "log");
    const subjects = evs.flatMap((e) => e.subjects);
    const ids = evs.map((e) => activityAnchor(e.key));
    const fav = unit.kind === "favorite";
    const verb = fav ? "favorited" : "added to watchlist";
    const one = subjects.length === 1 ? subjects[0] : null;
    const sameShow = subjects.every((sj) => sj.tmdbId === subjects[0].tmdbId);
    // An episode's card caption names it; a season (a poster card) is named here.
    const what = one && one.episode === null ? subjectLine(one) : null;
    const cards = subjects.map((sj, i) =>
      sj.episode !== null && sj.season !== null
        ? episodeCard({ key: `${sj.tmdbId}-${sj.season}-${sj.episode}-${i}`, tmdbId: sj.tmdbId, season: sj.season, episode: sj.episode, title: sj.title, episodeTitle: sj.episodeTitle, stillUrl: sj.stillUrl, backdropUrl: sj.backdropUrl, posterUrl: sj.posterUrl })
        : posterCard({ key: `${sj.tmdbId}-${sj.season}-${i}`, url: sj.posterUrl, href: subjectHref(sj), label: [sj.title, subjectLine(sj)].filter(Boolean).join(", "), height: posterHeight }),
    );
    return (
      <div id={ids[0]} className={`-mx-2 scroll-mt-24 px-2 py-2 ${highlight(target !== null && ids.includes(target))}`}>
        {ids.slice(1).map((a) => (
          <span key={a} id={a} aria-hidden className="block" />
        ))}
        <Heading
          title={sameShow ? subjects[0].title : `${subjects[0].title} and ${subjects.length - 1} more`}
          href={sameShow ? showHref(subjects[0].tmdbId) : null}
          icon={fav ? <HeartIcon filled className="h-3 w-3 shrink-0 text-gray-500" /> : <BookmarkIcon filled className="h-3 w-3 shrink-0 text-gray-500" />}
          line={what ? `${verb} · ${what}` : verb}
          time={ago ? ago(evs[0].createdMs) : null}
        />
        <PosterRow items={cards} shape="still" eager={2} label={`${subjects[0].title}, ${verb}`} />
      </div>
    );
  }
  const logs = unit.logs.filter((l): l is LogItem => l.kind === "log");
  const first = logs[0];
  const notes = logs.flatMap((l) => l.notes);
  const finished = unit.finished.show || unit.finished.seasons.length > 0;
  const cards: PosterRowItem[] = [];
  if (finished) {
    // The poster: the latest finished season's, else the show's.
    const latest = unit.finished.show ? null : Math.max(...unit.finished.seasons);
    const seasonLog = latest === null ? undefined : logs.find((l) => l.season === latest && l.seasonPosterUrl);
    cards.push(
      posterCard({
        key: `${first.key}-poster`,
        url: seasonLog?.seasonPosterUrl ?? first.posterUrl,
        href: seasonLog && latest !== null ? seasonHref(first.tmdbId, latest) : showHref(first.tmdbId),
        label: `${first.title}, ${unit.text}`,
        height: posterHeight,
      }),
    );
  } else if (posterForAll && logs.length > 1) {
    cards.push(posterCard({ key: `${first.key}-poster`, url: first.posterUrl, href: showHref(first.tmdbId), label: first.title, height: posterHeight }));
  }
  for (const l of logs) {
    const id = activityAnchor(l.key);
    // A card's heart: only a favorite of that very episode (cardHeart).
    cards.push(episodeCard({ ...l, key: l.key, id, className: highlight(target === id), flags: { ...l.flags, heart: cardHeart(l.flags, unit.favorite, l.season, l.episode) } }));
  }
  // Favorites drawn into this run answer to their own anchors (a home card's link).
  const absorbed = unit.absorbed.map((k) => activityAnchor(k));
  return (
    <div className={`-mx-2 scroll-mt-24 px-2 py-2 ${absorbed.length ? highlight(target !== null && absorbed.includes(target)) : ""}`}>
      {absorbed.map((a) => (
        <span key={a} id={a} aria-hidden className="block" />
      ))}
      <Heading
        title={first.title}
        href={showHref(first.tmdbId)}
        line={unit.text}
        binge={unit.binge}
        bingeDrawn={bingeDrawn}
        favorites={favoriteCount(unit.favorite)}
        favorited={favoriteLabel(unit.favorite, logs)}
        time={ago ? ago(first.createdMs) : null}
      />
      <PosterRow items={cards} shape="still" eager={2} label={`${first.title}, ${unit.text}`} />
      {notes.length > 0 && (
        <div className="mt-1">
          {notes.map((n) => (
            <NoteBody key={n.rkey} note={n} label={logs.length > 1 ? `S${n.season}E${n.episode}` : null} author={first.did} />
          ))}
        </div>
      )}
    </div>
  );
}

/** What a favorite / Watchlist subject is: "Season 2", "S2E5 · Title"; null for a show. */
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
