"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import EpisodeArt from "@/components/EpisodeArt";
import type { HistoryEntry, HistoryPage } from "@/lib/history";
import { episodeHref, showHref } from "@/lib/routes";

const dayHeading =
  "text-xs font-semibold uppercase tracking-wide text-gray-500";

// Newest watchedAt first. Pages arrive in rkey (creation-time) order, so a
// backdated log or an imported watch on a later page can belong above rows
// already shown; re-sorting everything loaded puts it under its own day.
function byWatchedAtDesc(a: HistoryEntry, b: HistoryEntry): number {
  return a.watchedAt < b.watchedAt ? 1 : a.watchedAt > b.watchedAt ? -1 : 0;
}

function merge(have: HistoryEntry[], more: HistoryEntry[]): HistoryEntry[] {
  const seen = new Set(have.map((e) => e.uri));
  return [...have, ...more.filter((e) => !seen.has(e.uri))].sort(byWatchedAtDesc);
}

type View = "episodes" | "shows";
const VIEW_KEY = "tvlog.historyView";

// The Shows view: one row per show (and per movie), its newest watch standing
// for it. `entries` is newest first, so the first entry seen for a show is its
// latest; regrouping everything loaded after each "Load more" means a show
// never appears twice and moves up if a later page holds a newer watch.
function latestPerTitle(entries: HistoryEntry[]): HistoryEntry[] {
  const seen = new Set<string>();
  return entries.filter((e) => {
    const key = `${e.kind}:${e.tmdbId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(d: Date, now: Date): string {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((today.getTime() - day.getTime()) / 86400000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

function timeLabel(d: Date): string {
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

interface Day {
  key: string;
  label: string;
  rows: { entry: HistoryEntry; time: string }[];
}

// Viewer-timezone days. Only ever run after mount: the server can't know the
// viewer's timezone (same reason WatchedAgo renders client-side).
function groupByLocalDay(entries: HistoryEntry[]): Day[] {
  const now = new Date();
  const days: Day[] = [];
  for (const entry of entries) {
    const d = new Date(entry.watchedAt);
    if (Number.isNaN(d.getTime())) continue;
    const key = localDayKey(d);
    let day = days[days.length - 1];
    if (!day || day.key !== key) {
      day = { key, label: dayLabel(d, now), rows: [] };
      days.push(day);
    }
    day.rows.push({ entry, time: timeLabel(d) });
  }
  return days;
}

function RowBody({ entry, time }: { entry: HistoryEntry; time: string }) {
  const subtitle =
    entry.kind === "episode"
      ? `S${entry.season}E${entry.episode}${entry.episodeName ? ` · ${entry.episodeName}` : ""}`
      : `Movie${entry.year ? ` · ${entry.year}` : ""}`;
  return (
    <>
      <div className="w-24 shrink-0">
        <EpisodeArt
          stillUrl={entry.kind === "episode" ? entry.stillUrl : null}
          backdropUrl={entry.kind === "episode" ? entry.backdropUrl : null}
          posterUrl={entry.posterUrl}
          sizes="96px"
          className="rounded"
        />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={entry.title}>
          {entry.title}
        </p>
        <p className="truncate text-xs text-gray-400" title={subtitle}>
          {subtitle}
        </p>
      </div>
      <span className="shrink-0 self-start pt-0.5 text-xs tabular-nums text-gray-500">
        {time}
      </span>
    </>
  );
}

const rowClass = "flex min-h-14 items-center gap-3 py-2";
// Phones: the "History" title sits in the app header's row (PageTitle), so the
// list starts right under the header with just this much air.
const listTop = "pt-3 sm:pt-0";

/** "Episodes | Shows": two flat text labels, the active one in body colour. */
function ViewSwitch({
  view,
  onChange,
}: {
  view: View;
  onChange: (v: View) => void;
}) {
  const option = (v: View, label: string) => (
    <button
      type="button"
      aria-pressed={view === v}
      onClick={() => onChange(v)}
      className={`flex min-h-11 items-center px-1.5 text-sm font-medium transition-colors ${
        view === v ? "text-[#ededed]" : "text-gray-600 hover:text-gray-400"
      }`}
    >
      {label}
    </button>
  );
  return (
    // 44px targets on a 16px line: the negative margin keeps the heading row
    // (and so the list) where it would be without the switch.
    <div role="group" aria-label="Group history by" className="-my-3.5 -mr-1.5 flex">
      {option("episodes", "Episodes")}
      {option("shows", "Shows")}
    </div>
  );
}

export function HistorySkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div aria-hidden className={`${listTop} animate-pulse`}>
      <div className="flex h-4 items-center">
        <div className="h-3 w-20 rounded bg-[#1c1c1c]" />
      </div>
      <ul className="mt-1">
        {Array.from({ length: rows }).map((_, i) => (
          <li key={i} className={rowClass}>
            <div className="aspect-video w-24 shrink-0 rounded bg-[#1c1c1c]" />
            <div className="flex-1">
              <div className="h-3.5 w-3/5 rounded bg-[#1c1c1c]" />
              <div className="mt-1.5 h-3 w-2/5 rounded bg-[#1c1c1c]" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The /history list: the first page arrives server-rendered as props; "Load
 * more" fetches the next one from GET /api/history with the PDS cursor. An
 * explicit button rather than infinite scroll, so a scroll to the bottom never
 * walks the diary by itself — each page is one deliberate request.
 */
export default function HistoryList({ initial }: { initial: HistoryPage }) {
  const [entries, setEntries] = useState(initial.entries);
  const [cursor, setCursor] = useState(initial.cursor);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [view, setView] = useState<View>("episodes");

  // The list only renders after mount anyway (viewer timezone), so reading
  // the remembered view here never flips what's on screen.
  useEffect(() => {
    try {
      if (localStorage.getItem(VIEW_KEY) === "shows") setView("shows");
    } catch {}
    setMounted(true);
  }, []);

  function changeView(v: View) {
    setView(v);
    try {
      localStorage.setItem(VIEW_KEY, v);
    } catch {}
  }

  async function loadMore() {
    if (!cursor || loading) return;
    setLoading(true);
    setFailed(false);
    try {
      const res = await fetch(`/api/history?cursor=${encodeURIComponent(cursor)}`);
      if (!res.ok) throw new Error(String(res.status));
      const page = (await res.json()) as HistoryPage;
      setEntries((have) => merge(have, page.entries));
      setCursor(page.cursor);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  if (entries.length === 0 && !cursor) {
    return <p className="text-sm text-gray-500">Nothing watched yet.</p>;
  }
  if (!mounted) return <HistorySkeleton />;

  const days = groupByLocalDay(
    view === "shows" ? latestPerTitle(entries) : entries,
  );
  return (
    <div className={listTop}>
      {days.map((day, i) => (
        <section key={day.key} className="mt-6 first:mt-0">
          <div className="flex items-center justify-between">
            <h2 className={dayHeading}>{day.label}</h2>
            {i === 0 && <ViewSwitch view={view} onChange={changeView} />}
          </div>
          <ul className="mt-1 divide-y divide-gray-900">
            {day.rows.map(({ entry, time }) => (
              <li key={entry.uri}>
                {entry.kind === "episode" ? (
                  <Link
                    href={
                      view === "shows"
                        ? showHref(entry.tmdbId)
                        : episodeHref(entry.tmdbId, entry.season, entry.episode)
                    }
                    prefetch={false}
                    className={rowClass}
                  >
                    <RowBody entry={entry} time={time} />
                  </Link>
                ) : (
                  <div className={rowClass}>
                    <RowBody entry={entry} time={time} />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}

      <div className="mt-8">
        {cursor ? (
          <>
            <button
              type="button"
              onClick={loadMore}
              disabled={loading}
              className="flex min-h-11 w-full items-center justify-center rounded-full border border-gray-800 bg-[#141414] text-sm font-medium text-gray-200 transition-colors hover:bg-gray-800 disabled:opacity-60"
            >
              {loading ? "Loading…" : "Load more"}
            </button>
            {failed && (
              <p role="status" className="mt-3 text-center text-sm text-gray-500">
                Couldn’t load more. Try again.
              </p>
            )}
          </>
        ) : (
          <p className="text-center text-sm text-gray-600">That’s everything.</p>
        )}
      </div>
    </div>
  );
}
