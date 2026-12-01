"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import type { HistoryShow, HistoryShowsPage } from "@/lib/historyShows";
import { countLabel, paceLabel } from "@/lib/showStats";
import { showHref } from "@/lib/routes";

// After this long without a first page, say why (a cold watch index reads the
// whole diary once).
const SLOW_MS = 3000;

// Rows: a 40px-wide 2:3 poster (60px tall), so a row is a little taller than
// an Episodes row (54px still) and holds title + two fact lines.
const rowClass = "relative flex items-center gap-3 py-2";
// Where the text column starts (poster + gap): the progress line runs from here.
const textInset = "left-[52px]";

function lastWatchedLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "";
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((today.getTime() - day.getTime()) / 86400000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

function ShowRow({ show, now }: { show: HistoryShow; now: Date }) {
  const s = show.stats;
  const progress = s.aired ? Math.min(1, s.airedWatched / s.aired) : null;
  return (
    <li>
      <Link href={showHref(show.tmdbId)} prefetch={false} className={rowClass}>
        <div className="relative aspect-[2/3] w-10 shrink-0 overflow-hidden rounded bg-[#1c1c1c]">
          {show.posterUrl && (
            <Image src={show.posterUrl} alt="" fill sizes="40px" className="object-cover" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={show.title}>
            {show.title}
          </p>
          <p className="truncate text-xs text-gray-400">{countLabel(s)}</p>
          {s.paceMs !== null && (
            <p className="truncate text-xs text-gray-500">
              {paceLabel(s.paceMs)}
              {s.binged && (
                <>
                  {" · "}
                  <span className="text-amber-400/80">binged</span>
                </>
              )}
            </p>
          )}
        </div>
        <span className="shrink-0 self-start pt-0.5 text-xs tabular-nums text-gray-500">
          {lastWatchedLabel(show.lastWatchedAt, now)}
        </span>
        {/* The row's divider doubles as its progress line: the share of
            aired episodes watched, a shade lighter than the rule. */}
        <span aria-hidden className={`absolute bottom-0 right-0 h-px bg-gray-900 ${textInset}`}>
          {progress !== null && progress > 0 && (
            <span
              className="absolute inset-y-0 left-0 bg-gray-700"
              style={{ width: `${progress * 100}%` }}
            />
          )}
        </span>
      </Link>
    </li>
  );
}

export function HistoryShowsSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <ul aria-hidden className="animate-pulse">
      {Array.from({ length: rows }).map((_, i) => (
        <li key={i} className={rowClass}>
          <div className="aspect-[2/3] w-10 shrink-0 rounded bg-[#1c1c1c]" />
          <div className="flex-1">
            <div className="h-3.5 w-3/5 rounded bg-[#1c1c1c]" />
            <div className="mt-1.5 h-3 w-2/5 rounded bg-[#1c1c1c]" />
            <div className="mt-1.5 h-3 w-1/4 rounded bg-[#1c1c1c]" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * /history's Shows view: every show the account has watched, newest watch
 * first, with lifetime counts and pace from GET /api/history/shows (the watch
 * index). Fetched in the browser when the view is first chosen, so the
 * Episodes view never waits on it; "Load more" pages through the rest.
 */
export default function HistoryShows() {
  const [shows, setShows] = useState<HistoryShow[] | null>(null);
  const [cursor, setCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);

  const load = useCallback(async (from?: string) => {
    setLoading(true);
    setFailed(false);
    try {
      const qs = from ? `?cursor=${encodeURIComponent(from)}` : "";
      const res = await fetch(`/api/history/shows${qs}`);
      if (!res.ok) throw new Error(String(res.status));
      const page = (await res.json()) as HistoryShowsPage;
      setShows((have) => {
        const seen = new Set((have ?? []).map((s) => s.tmdbId));
        return [...(have ?? []), ...page.shows.filter((s) => !seen.has(s.tmdbId))];
      });
      setCursor(page.cursor);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(id);
  }, [load]);

  if (shows === null) {
    if (failed) {
      return (
        <div className="pt-3 text-sm text-gray-500">
          Couldn’t load your shows.{" "}
          <button
            type="button"
            onClick={() => load()}
            className="inline-flex min-h-11 items-center text-gray-300 hover:text-white"
          >
            Try again
          </button>
        </div>
      );
    }
    return (
      <div className="pt-3">
        <HistoryShowsSkeleton />
        {slow && (
          <p role="status" className="mt-4 text-center text-sm text-gray-600">
            Counting every episode you’ve watched…
          </p>
        )}
      </div>
    );
  }

  if (shows.length === 0) {
    return <p className="pt-3 text-sm text-gray-500">Nothing watched yet.</p>;
  }

  const now = new Date();
  return (
    <div className="pt-3">
      <ul>
        {shows.map((show) => (
          <ShowRow key={show.tmdbId} show={show} now={now} />
        ))}
      </ul>
      <div className="mt-8">
        {cursor ? (
          <>
            <button
              type="button"
              onClick={() => load(cursor)}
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
