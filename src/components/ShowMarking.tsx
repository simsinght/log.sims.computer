"use client";

import { useEffect, useId, useState } from "react";
import SeasonSlider from "@/components/ui/SeasonSlider";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import type { WatchPrecision } from "@/lib/watchDate";
import { clampStop, sliderFloor, toMark, watchedThrough, type SeasonCount } from "@/lib/showLog";

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

/** What Save will mark: every aired, unlogged episode through `season`, at `when`. */
export interface MarkPlan {
  season: number;
  episodes: number;
  // Through the show's last aired season.
  toEnd: boolean;
  watchedAt: string;
  watchedAtPrecision?: WatchPrecision;
}

/**
 * The show rating sheet's opt-in episode marking (RatingSheet, shows only):
 * one row, "Mark episodes watched", closed when the sheet opens. Opened, it
 * shows the season slider (src/components/ui/SeasonSlider.tsx) with the
 * seasons already watched filled and nothing chosen, and the count line.
 * The date is the sheet's one Watch date row (`when`, null when not set).
 * Only a chosen season and a date make a plan (onPlan): a date alone, even
 * one prefilled from a stored finished date, marks nothing; closed again, or
 * left alone, there is no plan and Save marks nothing. A one-season show has
 * no slider: opening the row chooses its one season. The counts (aired,
 * unwatched per season) are read when the row is first opened (the catch-up
 * route's "through" dry run); `reloadKey` reads them again (after a save
 * that failed partway).
 */
export default function ShowMarking({
  tmdbId,
  title,
  seasonLabels,
  disabled,
  stuck,
  reloadKey,
  when,
  onPlan,
}: {
  tmdbId: number;
  title: string;
  // The aired regular seasons, as the page knows them (before the counts).
  seasonLabels: number[];
  disabled: boolean;
  // Logging is off for this sheet (a save it can't safely repeat).
  stuck: boolean;
  reloadKey: number;
  // The sheet's Watch date, null when not set.
  when: { watchedAt: string; watchedAtPrecision?: WatchPrecision } | null;
  onPlan: (plan: MarkPlan | null) => void;
}) {
  const sectionId = useId();
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<{ seasons: SeasonCount[]; max: number } | null>(null);
  const [countsError, setCountsError] = useState(false);
  const [countsTry, setCountsTry] = useState(0);
  const [target, setTarget] = useState<number | null>(null);
  const dateSet = when !== null;

  const lastSeason = seasonLabels[seasonLabels.length - 1] ?? 0;
  const wanted = open || counts !== null;
  useEffect(() => {
    if (!wanted || lastSeason < 1) return;
    let live = true;
    setCountsError(false);
    void (async () => {
      try {
        const res = await apiFetch("/api/log/catch-up", {
          method: "POST",
          json: { tmdbId, title, season: lastSeason, scope: "through", dryRun: true },
        });
        const body = await readJson<{ seasons: SeasonCount[]; max: number }>(res);
        if (!res.ok || !Array.isArray(body.seasons)) throw new Error(body.error ?? "Couldn't read the seasons");
        if (live) setCounts({ seasons: body.seasons, max: typeof body.max === "number" ? body.max : Infinity });
      } catch {
        if (live) setCountsError(true);
      }
    })();
    return () => {
      live = false;
    };
    // `wanted` turns on once; reloadKey / countsTry read again.
  }, [wanted, tmdbId, title, lastSeason, reloadKey, countsTry]);

  const seasons = counts?.seasons ?? null;
  const labels = seasons ? seasons.map((s) => s.season) : seasonLabels;
  const single = labels.length <= 1;
  const watched = seasons ? watchedThrough(seasons) : 0;
  const allWatched = seasons !== null && watched === seasons.length;
  const floor = seasons ? sliderFloor(seasons) : 1;
  // One season: chosen by opening the row.
  const stop = !seasons || allWatched ? null : single ? 1 : target === null ? null : clampStop(target, seasons);
  const newEps = seasons && stop !== null ? toMark(seasons, stop) : 0;
  const overLimit = counts !== null && newEps > counts.max;

  useEffect(() => {
    if (!open || stuck || stop === null || !when || newEps === 0 || overLimit || !seasons) {
      onPlan(null);
      return;
    }
    onPlan({
      season: seasons[stop - 1].season,
      episodes: newEps,
      toEnd: stop === seasons.length,
      watchedAt: when.watchedAt,
      ...(when.watchedAtPrecision ? { watchedAtPrecision: when.watchedAtPrecision } : {}),
    });
  }, [open, stuck, stop, when, newEps, overLimit, seasons, onPlan]);

  const line = countsError ? null : !seasons ? null : allWatched
    ? "All aired episodes watched"
    : stop === null
      ? watched > 0
        ? watched === 1
          ? `Season ${labels[0]} watched`
          : `Seasons ${labels[0]}–${labels[watched - 1]} watched`
        : null
      : overLimit
        ? `${plural(newEps, "episode")}, over the ${counts?.max} limit`
        : dateSet
          ? `Marks ${plural(newEps, "episode")} watched`
          : `Add a watch date to mark ${plural(newEps, "episode")}`;
  const rowClass = "flex min-h-[44px] w-full items-center justify-between gap-3 text-left text-sm";

  return (
    <div data-show-marking>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={sectionId}
        className={rowClass}
        data-show-marking-toggle
      >
        <span className="text-gray-200">Mark episodes watched</span>
        <ChevronDownIcon className={`h-4 w-4 shrink-0 text-gray-400 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div id={sectionId} className="pb-1">
          {!single && (
            <SeasonSlider
              labels={labels}
              value={stop}
              floor={floor}
              watched={watched}
              onChange={setTarget}
              label="Mark watched through season"
              disabled={!seasons || allWatched || disabled || stuck}
            />
          )}
          <p className={`text-xs text-gray-500 ${single ? "pb-1" : "min-h-[1rem] pt-2"}`} data-mark-line>
            {countsError ? (
              <button type="button" onClick={() => setCountsTry((n) => n + 1)} className="text-gray-400 hover:text-gray-200">
                Couldn&apos;t read the seasons. Try again
              </button>
            ) : (
              line
            )}
          </p>
        </div>
      )}
    </div>
  );
}
