"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { HistoryEntry, HistoryPage } from "@/lib/history";
import { episodeHref, noteHref } from "@/lib/routes";
import { UNDATED_LABEL, groupByTimeBucket } from "@/lib/timeBuckets";
import { smallSectionHeading } from "@/components/ui/headings";
import { HistorySkeleton, RowBody, rowClass } from "@/components/HistoryList";
import { PagedEmpty, PagedRows, usePagedLoad } from "@/components/HistoryPaging";
import TitleSwitch from "@/components/TitleSwitch";

function byWatchedAtDesc(a: HistoryEntry, b: HistoryEntry): number {
  return a.watchedAt < b.watchedAt ? 1 : a.watchedAt > b.watchedAt ? -1 : 0;
}

// As /history's list: index pages come in true watched order and are
// appended; PDS pages (rkey order) are merged and re-sorted.
function merge(have: HistoryEntry[], page: HistoryPage): HistoryEntry[] {
  const seen = new Set(have.map((e) => e.uri));
  const all = [...have, ...page.entries.filter((e) => !seen.has(e.uri))];
  return page.ordered ? all : all.sort(byWatchedAtDesc);
}

/** The page title in /history's place (TitleSwitch with no switch); loading.tsx renders it too. */
export function PersonHistoryTitle() {
  return <TitleSwitch title="History" options={[]} value={null} onChange={() => {}} ariaLabel="History" />;
}

function rkeyOf(uri: string): string {
  return uri.slice(uri.lastIndexOf("/") + 1);
}

/**
 * Someone else's full public history (/profile/<actor>/history): /history's
 * Episodes rows, day groups and "Load more", read-only (no search, filters,
 * Seasons/Shows or edit). A row with a public note opens that note's page;
 * any other opens the episode.
 */
export default function PersonHistoryList({
  initial,
  endpoint,
  author,
}: {
  initial: HistoryPage;
  endpoint: string;
  author: string;
}) {
  const [entries, setEntries] = useState(() => merge([], initial));
  const [cursor, setCursor] = useState(initial.cursor);
  const [mounted, setMounted] = useState(false);
  const land = useCallback((body: unknown) => {
    const page = body as HistoryPage;
    setEntries((have) => merge(have, page));
    setCursor(page.cursor);
  }, []);
  const { load, loading, failed } = usePagedLoad(endpoint, land);

  // Days are the viewer's (timezone), so the list renders after mount.
  useEffect(() => setMounted(true), []);

  if (entries.length === 0 && !cursor) {
    return (
      <PagedEmpty status={null} stale={false}>
        Nothing logged yet.
      </PagedEmpty>
    );
  }
  if (!mounted) return <HistorySkeleton />;

  const groups = groupByTimeBucket(entries, (e) => e, new Date(), UNDATED_LABEL);
  return (
    <PagedRows
      status={null}
      stale={false}
      cursor={cursor}
      loading={loading}
      failed={failed}
      onMore={() => {
        if (cursor && !loading) void load("", cursor);
      }}
    >
      {groups.map(({ bucket, rows }) => (
        <section key={bucket.key} className="mt-6 first:mt-0">
          <h2 className={smallSectionHeading}>{bucket.label}</h2>
          <ul className="mt-1 divide-y divide-gray-900">
            {rows.map(({ item: entry, stamp: time }) => (
              <li key={entry.uri}>
                <Link
                  href={
                    entry.hasNote
                      ? noteHref(author, rkeyOf(entry.uri))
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
