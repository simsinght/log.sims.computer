"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import type { HistoryShowsPage } from "@/lib/historyShows";
import type { HistorySeasonsPage } from "@/lib/historySeasons";
import { bingeStage, countLabel, paceLabel, type ShowStats } from "@/lib/showStats";
import BingeBadge, { AsAiredBadge, drawsOutside } from "@/components/BingeBadge";
import { seasonHref, showHref } from "@/lib/routes";
import { UNDATED_LABEL, groupByTimeBucket } from "@/lib/timeBuckets";
import { watchRangeLines } from "@/lib/watchRange";
import type { WatchPrecision } from "@/lib/watchDate";
import { useHistoryView } from "@/components/HistoryView";
import { FilterStatus } from "@/components/HistoryList";
import { revalidateRows, sameJson } from "@/lib/historySnapshot";
import {
  swapKeepingPlace,
  useKeepList,
  useRestoredList,
  useRevalidateRestored,
} from "@/lib/useHistorySnapshot";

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
const listTop = "pt-3 sm:pt-0";

// One row of the Shows or Seasons view.
interface RollupRow {
  key: string;
  href: string;
  title: string;
  // Seasons view: "Season 2" / "Specials", before the count.
  season?: string;
  posterUrl: string | null;
  lastWatchedAt: string;
  lastWatchedPrecision?: WatchPrecision;
  stats: ShowStats;
}

function RollupItem({
  row,
  stamp,
  range,
}: {
  row: RollupRow;
  stamp: string;
  range: string[] | null;
}) {
  const s = row.stats;
  const progress = s.aired ? Math.min(1, s.airedWatched / s.aired) : null;
  // Older cached pages may carry only the boolean.
  const level = s.bingeLevel ?? (s.binged ? 1 : 0);
  // Every binge stage draws outside its line (smoke and flames above,
  // the kindling's band just below).
  const fire = drawsOutside(level);
  // "As it aired" shares the pace line with the smaller stages; the full
  // fire takes the room for itself.
  const aired = Boolean(s.asAired) && bingeStage(level) !== "fire";
  return (
    <li>
      <Link href={row.href} prefetch={false} className={rowClass}>
        <div className="relative aspect-[2/3] w-10 shrink-0 overflow-hidden rounded bg-[#1c1c1c]">
          {row.posterUrl && (
            <Image src={row.posterUrl} alt="" fill sizes="40px" className="object-cover" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={row.title}>
            {row.title}
          </p>
          {/* The binge drawing on the line below may rise into this one: the
              count stays on top of it. */}
          <p className={`truncate text-xs text-gray-400 ${fire ? "relative z-10" : ""}`}>
            {row.season && <span className="text-gray-300">{row.season} · </span>}
            {countLabel(s)}
          </p>
          {s.paceMs !== null && (
            // The binge drawing leaves its line, so that line can't clip; it is
            // short enough never to need truncating, and it never wraps.
            <p className={`${fire ? "whitespace-nowrap" : "truncate"} text-xs text-gray-500`}>
              {paceLabel(s.paceMs)}
              {level > 0 && (
                <>
                  {" · "}
                  <BingeBadge level={level} />
                </>
              )}
              {aired && (
                <>
                  {" · "}
                  <AsAiredBadge />
                </>
              )}
            </p>
          )}
        </div>
        {/* When: the watch date range, start over end (one line for a
            single day, which shows like the Episodes view: its time under a
            day heading, else its date). */}
        <span className="flex shrink-0 flex-col items-end self-start pt-0.5 text-xs tabular-nums text-gray-500">
          {/* A show with only undated logs has no stamp: nothing here. */}
          {(range && range.length > 1 ? range : [stamp]).filter(Boolean).map((l) => (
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
              className="absolute bottom-0 left-0 h-[1.5px] bg-gray-500"
              style={{ width: `${progress * 100}%` }}
            />
          )}
        </span>
      </Link>
    </li>
  );
}

// Where each view's rows come from.
const KINDS = {
  shows: {
    endpoint: "/api/history/shows",
    noun: "shows",
    rows: (page: unknown): { rows: RollupRow[]; cursor?: string } => {
      const p = page as HistoryShowsPage;
      return {
        rows: p.shows.map((x) => ({
          key: String(x.tmdbId),
          href: showHref(x.tmdbId),
          title: x.title,
          posterUrl: x.posterUrl,
          lastWatchedAt: x.lastWatchedAt,
          lastWatchedPrecision: x.lastWatchedPrecision,
          stats: x.stats,
        })),
        cursor: p.cursor,
      };
    },
  },
  seasons: {
    endpoint: "/api/history/seasons",
    noun: "seasons",
    rows: (page: unknown): { rows: RollupRow[]; cursor?: string } => {
      const p = page as HistorySeasonsPage;
      return {
        rows: p.seasons.map((x) => ({
          key: `${x.tmdbId}:${x.season}`,
          href: seasonHref(x.tmdbId, x.season),
          title: x.title,
          // A specials row's count already says "3 specials".
          season: x.season === 0 ? undefined : x.seasonName,
          posterUrl: x.posterUrl,
          lastWatchedAt: x.lastWatchedAt,
          lastWatchedPrecision: x.lastWatchedPrecision,
          stats: x.stats,
        })),
        cursor: p.cursor,
      };
    },
  },
} as const;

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
export default function HistoryShows({ active = true }: { active?: boolean }) {
  return <HistoryRollup kind="shows" active={active} />;
}

/**
 * /history's Seasons view: one row per (show, season) watched, newest watch
 * first, each with that season's own count, pace, badges and dates, from GET
 * /api/history/seasons. Same loading and paging as Shows.
 */
export function HistorySeasons({ active = true }: { active?: boolean }) {
  return <HistoryRollup kind="seasons" active={active} />;
}

/**
 * The search/filters (`query`, from HistoryView) go with every request; when
 * they change, page 1 is fetched again once the view is showing (`active`),
 * the rows already up staying (dimmed) until it lands.
 */
function HistoryRollup({ kind, active }: { kind: keyof typeof KINDS; active: boolean }) {
  const conf = KINDS[kind];
  const { query } = useHistoryView();
  // Back on /history: the rows (and pages) as they were left.
  const restored = useRestoredList<RollupRow>(kind);
  const [shows, setShows] = useState<RollupRow[] | null>(restored?.rows ?? null);
  // The query the rows on screen are for.
  const [shownQuery, setShownQuery] = useState<string | null>(restored?.shownQuery ?? null);
  const [cursor, setCursor] = useState<string | undefined>(restored?.cursor);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [slow, setSlow] = useState(false);
  // Only the newest request may land (an older query's page arriving late
  // must not replace a newer one's).
  const seq = useRef(0);

  const load = useCallback(
    async (q: string, from?: string) => {
      const mine = ++seq.current;
      setLoading(true);
      setFailed(false);
      try {
        const params = new URLSearchParams(q);
        if (from) params.set("cursor", from);
        const qs = params.toString();
        const res = await fetch(`${conf.endpoint}${qs ? `?${qs}` : ""}`);
        if (!res.ok) throw new Error(String(res.status));
        const page = conf.rows(await res.json());
        if (mine !== seq.current) return;
        setShows((have) => {
          if (!from) return page.rows;
          const seen = new Set((have ?? []).map((s) => s.key));
          return [...(have ?? []), ...page.rows.filter((s) => !seen.has(s.key))];
        });
        setShownQuery(q);
        setCursor(page.cursor);
      } catch {
        if (mine === seq.current) setFailed(true);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [conf],
  );
  useKeepList(kind, shows && { rows: shows, cursor, shownQuery });

  // Restored rows may be stale (a log made since): re-read them quietly,
  // unless a load of the user's own has started meanwhile.
  useRevalidateRestored(
    kind,
    restored !== null,
    active,
    () =>
      revalidateRows(
        { rows: restored?.rows ?? [], cursor: restored?.cursor, shownQuery: restored?.shownQuery ?? null },
        async (from) => {
          const params = new URLSearchParams(restored?.shownQuery ?? "");
          if (from) params.set("cursor", from);
          const qs = params.toString();
          const res = await fetch(`${conf.endpoint}${qs ? `?${qs}` : ""}`);
          if (!res.ok) throw new Error(String(res.status));
          return conf.rows(await res.json());
        },
        (have, rows) => {
          const seen = new Set(have.map((s) => s.key));
          return [...have, ...rows.filter((s) => !seen.has(s.key))];
        },
        sameJson,
      ),
    (fresh) => {
      if (seq.current !== 0) return;
      swapKeepingPlace(() => {
        setShows(fresh.rows);
        setCursor(fresh.cursor);
      });
    },
  );

  useEffect(() => {
    if (!active || shownQuery === query) return;
    void load(query);
    const id = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(id);
    // shownQuery is left out on purpose: a landed page must not start another.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, query, load]);

  if (shows === null) {
    if (failed) {
      return (
        <div className={`${listTop} text-sm text-gray-500`}>
          Couldn’t load your {conf.noun}.{" "}
          <button
            type="button"
            onClick={() => load(query)}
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

  const stale = shownQuery !== query;
  const status = <FilterStatus stale={stale} failed={failed} onRetry={() => void load(query)} />;
  if (shows.length === 0) {
    return (
      <div className={listTop}>
        {status}
        <p className={`text-sm text-gray-500 ${stale ? "opacity-50" : ""}`}>
          {shownQuery ? `No ${conf.noun} match.` : "Nothing watched yet."}
        </p>
      </div>
    );
  }

  // Viewer-timezone buckets by each show's latest watch (this view only
  // renders in the browser: its data is fetched after mount). Shows whose
  // logs are all undated come last, under "Date unknown".
  const now = new Date();
  // A coarse latest watch groups (and stamps) at its own precision.
  const groups = groupByTimeBucket(
    shows,
    (s) => ({ watchedAt: s.lastWatchedAt, watchedAtPrecision: s.lastWatchedPrecision }),
    now,
    UNDATED_LABEL,
  );
  return (
    <div className={listTop}>
      {status}
      <div className={`transition-opacity ${stale ? "opacity-50" : ""}`} aria-busy={stale}>
        {groups.map(({ bucket, rows }) => (
          <section key={bucket.key} className="mt-6 first:mt-0">
            <h2 className={bucketHeading}>{bucket.label}</h2>
            <ul className="mt-1">
              {rows.map(({ item: row, stamp }) => (
                <RollupItem
                  key={row.key}
                  row={row}
                  stamp={stamp}
                  range={watchRangeLines(
                    row.stats.firstWatchedAt && {
                      watchedAt: row.stats.firstWatchedAt,
                      watchedAtPrecision: row.stats.firstWatchedPrecision,
                    },
                    row.stats.lastWatchedAt && {
                      watchedAt: row.stats.lastWatchedAt,
                      watchedAtPrecision: row.stats.lastWatchedPrecision,
                    },
                    now,
                  )}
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
                onClick={() => load(query, cursor)}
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
