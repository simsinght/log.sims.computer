"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import EpisodeArt from "@/components/EpisodeArt";
import HistoryNoteGlyph from "@/components/HistoryNoteGlyph";
import { FavoriteMark } from "@/components/FavoriteMark";
import type { HistoryEntry, HistoryPage } from "@/lib/history";
import { episodeHref, noteHref } from "@/lib/routes";
import { rkeyOfUri } from "@/lib/historyNotesCore";
import { UNDATED_LABEL, groupByTimeBucket } from "@/lib/timeBuckets";
import { useHistoryView } from "@/components/HistoryView";
import { smallSectionHeading } from "@/components/ui/headings";
import { FilterStatus, PagedEmpty, PagedRows, listTop, useKeptPages, usePagedLoad } from "@/components/HistoryPaging";
import { useRestoredList } from "@/lib/client/useHistorySnapshot";

// Newest watchedAt first; undated logs ("" — date unknown) sort last. PDS pages arrive in rkey (creation-time) order, so a
// backdated log or an imported watch on a later page can belong above rows
// already shown; re-sorting everything loaded puts it under its own day.
// Pages from the appview (`ordered`) are already in true watched order across
// pages, so they are appended as they come.
function byWatchedAtDesc(a: HistoryEntry, b: HistoryEntry): number {
  return a.watchedAt < b.watchedAt ? 1 : a.watchedAt > b.watchedAt ? -1 : 0;
}

function merge(have: HistoryEntry[], page: HistoryPage): HistoryEntry[] {
  const seen = new Set(have.map((e) => e.uri));
  const all = [...have, ...page.entries.filter((e) => !seen.has(e.uri))];
  return page.ordered ? all : all.sort(byWatchedAtDesc);
}

export function RowBody({ entry, time }: { entry: HistoryEntry; time: string }) {
  const subtitle = `S${entry.season}E${entry.episode}${entry.episodeName ? ` · ${entry.episodeName}` : ""}`;
  return (
    <>
      <div className="w-24 shrink-0">
        <EpisodeArt
          stillUrl={entry.stillUrl}
          backdropUrl={entry.backdropUrl}
          posterUrl={entry.posterUrl}
          sizes="96px"
          className="rounded"
        />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium" title={entry.title}>
          {entry.title}
        </p>
        {/* A note on this log: the Activity rows' quiet note glyph (12px,
            grey) after the episode line. The row opens the episode, where
            the note is (on someone else's history: their note's page). */}
        <p className="flex min-w-0 items-center gap-1.5 text-xs text-gray-400">
          <span className="truncate" title={subtitle}>
            {subtitle}
          </span>
          {entry.hasNote && <HistoryNoteGlyph />}
          {entry.favorite && <FavoriteMark />}
        </p>
      </div>
      <span className="shrink-0 self-start pt-0.5 text-xs tabular-nums text-gray-500">
        {time}
      </span>
    </>
  );
}

export const rowClass = "flex min-h-14 items-center gap-3 py-2";

export function HistorySkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div aria-hidden className={`${listTop} animate-pulse`}>
      <div className="flex h-4 items-center">
        <div className="h-3 w-20 rounded bg-raised" />
      </div>
      <ul className="mt-1">
        {Array.from({ length: rows }).map((_, i) => (
          <li key={i} className={rowClass}>
            <div className="aspect-video w-24 shrink-0 rounded bg-raised" />
            <div className="flex-1">
              <div className="h-3.5 w-3/5 rounded bg-raised" />
              <div className="mt-1.5 h-3 w-2/5 rounded bg-raised" />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The /history list: the first page arrives server-rendered as props (for
 * the search/filters in the URL then, `initialQuery`); "Load more" fetches
 * the next one from GET /api/history with the page's cursor. An explicit
 * button rather than infinite scroll, so a scroll to the bottom never walks
 * the diary by itself — each page is one deliberate request. When the
 * search/filters change (HistoryView), page 1 is fetched again for them, the
 * rows already up staying (dimmed) until it lands.
 */
export default function HistoryList({
  initial,
  initialQuery = "",
}: {
  initial: HistoryPage;
  initialQuery?: string;
}) {
  const { query, view, api, noteAuthor, filter } = useHistoryView();
  // Back on /history: the rows (and pages) as they were left.
  const restored = useRestoredList<HistoryEntry>("episodes");
  const [entries, setEntries] = useState(restored?.rows ?? initial.entries);
  const [cursor, setCursor] = useState(restored ? restored.cursor : initial.cursor);
  // The query the rows on screen are for.
  const [shownQuery, setShownQuery] = useState(restored?.shownQuery ?? initialQuery);
  const [mounted, setMounted] = useState(restored !== null);
  const land = useCallback((body: unknown, q: string, from?: string) => {
    const page = body as HistoryPage;
    setEntries((have) => (from ? merge(have, page) : merge([], page)));
    setShownQuery(q);
    setCursor(page.cursor);
  }, []);
  const { load, loading, failed, started } = usePagedLoad(api, land);
  let ordered = false;
  useKeptPages<HistoryEntry>({
    view: "episodes",
    endpoint: api,
    active: view === "episodes",
    restored,
    part: { rows: entries, cursor, shownQuery },
    toPage: (body) => {
      const page = body as HistoryPage;
      ordered = Boolean(page.ordered);
      return { rows: page.entries, cursor: page.cursor };
    },
    combine: (have, rows) => merge(have, { entries: rows, ordered }),
    started,
    apply: (fresh) => {
      setEntries(fresh.rows);
      setCursor(fresh.cursor);
    },
  });

  // Days are the viewer's (timezone), so the list renders after mount.
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (query !== shownQuery) void load(query);
    // shownQuery is left out on purpose: a landed page must not start another.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  function loadMore() {
    if (!cursor || loading) return;
    void load(shownQuery, cursor);
  }

  const stale = shownQuery !== query;
  const status = <FilterStatus stale={stale} failed={failed} onRetry={() => void load(query)} />;
  if (entries.length === 0 && !cursor) {
    return (
      <PagedEmpty status={status} stale={stale}>
        {/* Episodes have no ratings: the rating filter matches seasons and shows. */}
        {shownQuery && filter.rating !== null
          ? "Episodes aren’t rated. Ratings are on seasons and shows."
          : shownQuery
            ? "No episodes match."
            : "Nothing watched yet."}
      </PagedEmpty>
    );
  }
  if (!mounted) return <HistorySkeleton />;

  // Viewer-timezone buckets (days, then months, a range, years): only ever
  // after mount, as the server can't know the timezone (see WatchedAgo).
  // Logs marked "date unknown" come last, in a group of their own.
  // A coarse log goes under a heading no finer than what it knows, stamped
  // "Mar 2019" / "2019" (timeBuckets.coarseTimeBucket).
  const groups = groupByTimeBucket(entries, (e) => e, new Date(), UNDATED_LABEL);
  return (
    <PagedRows
      status={status}
      stale={stale}
      cursor={cursor}
      loading={loading}
      failed={failed}
      onMore={loadMore}
    >
      {groups.map(({ bucket, rows }) => (
        <section key={bucket.key} className="mt-6 first:mt-0">
          <div className="flex items-center justify-between">
            <h2 className={smallSectionHeading}>{bucket.label}</h2>
          </div>
          <ul className="mt-1 divide-y divide-gray-900">
            {rows.map(({ item: entry, stamp: time }) => (
              <li key={entry.uri}>
                <Link
                  href={
                    // Someone else's log with their public note: the note's page.
                    noteAuthor && entry.hasNote
                      ? noteHref(noteAuthor, rkeyOfUri(entry.uri))
                      : episodeHref(entry.tmdbId, entry.season, entry.episode)
                  }
                  prefetch={false}
                  className={rowClass}
                >
                  <RowBody entry={entry} time={time} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </PagedRows>
  );
}
