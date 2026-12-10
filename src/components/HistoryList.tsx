"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import EpisodeArt from "@/components/EpisodeArt";
import type { HistoryEntry, HistoryPage } from "@/lib/history";
import { episodeHref } from "@/lib/routes";
import { UNDATED_LABEL, groupByTimeBucket } from "@/lib/timeBuckets";
import { useHistoryView } from "@/components/HistoryView";
import { revalidateRows, sameJson } from "@/lib/historySnapshot";
import {
  swapKeepingPlace,
  useKeepList,
  useRestoredList,
  useRevalidateRestored,
} from "@/lib/useHistorySnapshot";

const dayHeading =
  "text-xs font-semibold uppercase tracking-wide text-gray-500";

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

function RowBody({ entry, time }: { entry: HistoryEntry; time: string }) {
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

// After this long waiting on a new search/filter, say what's happening (a
// cold TMDB cache can take seconds: every watched season's listing).
const SLOW_FILTER_MS = 1500;

/**
 * The line above a view's rows while its page for a new search/filter is
 * on the way (after SLOW_FILTER_MS), or when that page failed.
 */
export function FilterStatus({
  stale,
  failed,
  onRetry,
}: {
  stale: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!stale) return;
    const id = setTimeout(() => setSlow(true), SLOW_FILTER_MS);
    return () => clearTimeout(id);
  }, [stale]);
  if (!stale || (!failed && !slow)) return null;
  return (
    <p role="status" className="-mt-1 mb-3 text-sm text-gray-500">
      {failed ? (
        <>
          Couldn’t search your history.{" "}
          <button type="button" onClick={onRetry} className="text-gray-300 hover:text-white">
            Try again
          </button>
        </>
      ) : (
        "Looking through everything you’ve watched…"
      )}
    </p>
  );
}
// Phones: the "History" title sits in the app header's row (HistoryTitle) and
// its three-label switch hangs 27px below that row at the right, so the list
// starts a little lower (the first heading sits beside the lowest label, and
// the first row starts just under the switch).
const listTop = "pt-3 sm:pt-0";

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
  const { query, view } = useHistoryView();
  // Back on /history: the rows (and pages) as they were left.
  const restored = useRestoredList<HistoryEntry>("episodes");
  const [entries, setEntries] = useState(restored?.rows ?? initial.entries);
  const [cursor, setCursor] = useState(restored ? restored.cursor : initial.cursor);
  // The query the rows on screen are for.
  const [shownQuery, setShownQuery] = useState(restored?.shownQuery ?? initialQuery);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [mounted, setMounted] = useState(restored !== null);
  // Only the newest request may land.
  const seq = useRef(0);
  useKeepList("episodes", { rows: entries, cursor, shownQuery });

  // Restored rows may be stale (a log made since): re-read them quietly,
  // unless a load of the user's own has started meanwhile.
  useRevalidateRestored(
    "episodes",
    restored !== null,
    view === "episodes",
    () => {
      let ordered = false;
      return revalidateRows(
        { rows: entries, cursor, shownQuery },
        async (from) => {
          const params = new URLSearchParams(shownQuery);
          if (from) params.set("cursor", from);
          const qs = params.toString();
          const res = await fetch(`/api/history${qs ? `?${qs}` : ""}`);
          if (!res.ok) throw new Error(String(res.status));
          const page = (await res.json()) as HistoryPage;
          ordered = Boolean(page.ordered);
          return { rows: page.entries, cursor: page.cursor };
        },
        (have, rows) => merge(have, { entries: rows, ordered }),
        sameJson,
      );
    },
    (fresh) => {
      if (seq.current !== 0) return;
      swapKeepingPlace(() => {
        setEntries(fresh.rows);
        setCursor(fresh.cursor);
      });
    },
  );

  // Days are the viewer's (timezone), so the list renders after mount.
  useEffect(() => setMounted(true), []);

  async function load(q: string, from?: string) {
    const mine = ++seq.current;
    setLoading(true);
    setFailed(false);
    try {
      const params = new URLSearchParams(q);
      if (from) params.set("cursor", from);
      const qs = params.toString();
      const res = await fetch(`/api/history${qs ? `?${qs}` : ""}`);
      if (!res.ok) throw new Error(String(res.status));
      const page = (await res.json()) as HistoryPage;
      if (mine !== seq.current) return;
      setEntries((have) => (from ? merge(have, page) : merge([], page)));
      setShownQuery(q);
      setCursor(page.cursor);
    } catch {
      if (mine === seq.current) setFailed(true);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }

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
      <div className={listTop}>
        {status}
        <p className={`text-sm text-gray-500 ${stale ? "opacity-50" : ""}`}>
          {shownQuery ? "No episodes match." : "Nothing watched yet."}
        </p>
      </div>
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
    <div className={listTop}>
      {status}
      <div className={`transition-opacity ${stale ? "opacity-50" : ""}`} aria-busy={stale}>
        {groups.map(({ bucket, rows }) => (
          <section key={bucket.key} className="mt-6 first:mt-0">
            <div className="flex items-center justify-between">
              <h2 className={dayHeading}>{bucket.label}</h2>
            </div>
            <ul className="mt-1 divide-y divide-gray-900">
              {rows.map(({ item: entry, stamp: time }) => (
                <li key={entry.uri}>
                  <Link
                    href={episodeHref(entry.tmdbId, entry.season, entry.episode)}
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

        <div className="mt-8">
          {cursor ? (
            <>
              <button
                type="button"
                onClick={loadMore}
                disabled={loading || stale}
                className="flex min-h-11 w-full items-center justify-center rounded-full border border-gray-800 bg-[#141414] text-sm font-medium text-gray-200 transition-colors hover:bg-gray-800 disabled:opacity-60"
              >
                {loading ? "Loading…" : "Load more"}
              </button>
              {failed && !stale && (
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
    </div>
  );
}
