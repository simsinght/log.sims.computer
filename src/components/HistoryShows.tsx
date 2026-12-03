"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import type { HistoryShow, HistoryShowsPage } from "@/lib/historyShows";
import { countLabel, paceLabel } from "@/lib/showStats";
import BingeBadge, {
  BINGE_FIERY_AT_END,
  EMBER_LINE,
  drawsOutside,
  hotRow,
} from "@/components/BingeBadge";
import { showHref } from "@/lib/routes";
import { groupByTimeBucket } from "@/lib/timeBuckets";
import { watchRangeLines } from "@/lib/watchRange";


// After this long without a first page, say why (a cold watch index reads the
// whole diary once).
const SLOW_MS = 3000;

// Rows: a 40px-wide 2:3 poster (60px tall), so a row is a little taller than
// an Episodes row (54px still) and holds title + two fact lines.
const rowClass = "relative flex items-center gap-3 py-2";
// Where the text column starts (poster + gap): the progress line runs from here.
const textInset = "left-[52px]";
// Same headings and top air as the Episodes view (HistoryList).
const bucketHeading = "text-xs font-semibold uppercase tracking-wide text-gray-500";
const listTop = "pt-6 sm:pt-0";

function ShowRow({
  show,
  stamp,
  range,
}: {
  show: HistoryShow;
  stamp: string;
  range: string[] | null;
}) {
  const s = show.stats;
  const progress = s.aired ? Math.min(1, s.airedWatched / s.aired) : null;
  // Older cached pages may carry only the boolean.
  const level = s.bingeLevel ?? (s.binged ? 1 : 0);
  const hot = hotRow(level);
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
          {/* Drawn flames from the line below may rise into this one: the
              count stays on top of them. */}
          <p
            className={`truncate text-xs text-gray-400 ${drawsOutside(level) ? "relative z-10" : ""}`}
          >
            {countLabel(s)}
          </p>
          {s.paceMs !== null && (
            // Drawn flames rise above the line, so it can't clip (it is short
            // enough never to need truncating).
            drawsOutside(level) && BINGE_FIERY_AT_END ? (
              <p className="flex whitespace-nowrap text-xs text-gray-500">
                {paceLabel(s.paceMs)}
                <span className="ml-auto">
                  <BingeBadge level={level} />
                </span>
              </p>
            ) : (
              <p
                className={`${drawsOutside(level) ? "whitespace-nowrap" : "truncate"} text-xs text-gray-500`}
              >
                {paceLabel(s.paceMs)}
                {level > 0 && (
                  <>
                    {" · "}
                    <BingeBadge level={level} />
                  </>
                )}
              </p>
            )
          )}
        </div>
        {/* When: the watch date range, start over end (one line for a
            single day, which shows like the Episodes view: its time under a
            day heading, else its date). */}
        <span className="flex shrink-0 flex-col items-end self-start pt-0.5 text-xs tabular-nums text-gray-500">
          {(range && range.length > 1 ? range : [stamp]).map((l) => (
            <span key={l} className="whitespace-nowrap">
              {l}
            </span>
          ))}
        </span>
        {/* The row's divider doubles as its progress line: the share of
            aired episodes watched, brighter and a hair thicker than the rule. */}
        <span aria-hidden className={`absolute bottom-0 right-0 h-px bg-gray-900 ${textInset}`}>
          {progress !== null && progress > 0 && (
            <span
              className={`absolute bottom-0 left-0 h-[1.5px] ${hot ? "" : "bg-gray-500"}`}
              style={{
                width: `${progress * 100}%`,
                ...(hot ? { backgroundImage: EMBER_LINE } : {}),
              }}
            />
          )}
        </span>
      </Link>
    </li>
  );
}

export function HistoryShowsSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div aria-hidden className="animate-pulse">
      <div className="flex h-4 items-center">
        <div className="h-3 w-20 rounded bg-[#1c1c1c]" />
      </div>
      <ul className="mt-1">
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
    </div>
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
        <div className={`${listTop} text-sm text-gray-500`}>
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
      <div className={listTop}>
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
    return <p className={`${listTop} text-sm text-gray-500`}>Nothing watched yet.</p>;
  }

  // Viewer-timezone buckets by each show's latest watch (this view only
  // renders in the browser: its data is fetched after mount).
  const now = new Date();
  const groups = groupByTimeBucket(shows, (s) => s.lastWatchedAt, now);
  return (
    <div className={listTop}>
      {groups.map(({ bucket, rows }) => (
        <section key={bucket.key} className="mt-6 first:mt-0">
          <h2 className={bucketHeading}>{bucket.label}</h2>
          <ul className="mt-1">
            {rows.map(({ item: show, stamp }) => (
              <ShowRow
                key={show.tmdbId}
                show={show}
                stamp={stamp}
                range={watchRangeLines(show.stats.firstWatchedAt, show.stats.lastWatchedAt, now)}
              />
            ))}
          </ul>
        </section>
      ))}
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
