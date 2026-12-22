"use client";

import { useCallback, useEffect, useId, useState } from "react";
import WheelDatePicker, { type PickPrecision } from "@/components/WheelDatePicker";
import SeasonSlider from "@/components/ui/SeasonSlider";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import { dateRowLabel } from "@/lib/dateRowLabel";
import { toWatchWhen, type WatchPrecision } from "@/lib/watchDate";
import { clampStop, sliderFloor, toMark, watchedThrough, type SeasonCount } from "@/lib/showLog";

const PRECISIONS = ["day", "month", "year"] as const;

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function thisMonth(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), 1, 12);
}

/** What Save will mark: every aired, unlogged episode through `season`, at `when`. */
export interface MarkPlan {
  season: number;
  episodes: number;
  watchedAt: string;
  watchedAtPrecision?: WatchPrecision;
}

/**
 * The show rating sheet's opt-in episode marking (RatingSheet, shows only):
 * one row, "Mark episodes watched", closed when the sheet opens. Opened, it
 * shows the season slider (src/components/ui/SeasonSlider.tsx) with the
 * seasons already watched filled and nothing chosen, and its own Watch date
 * (not set). Only a chosen season and a set date make a plan (onPlan); closed
 * again, or left alone, there is none and Save marks nothing. A one-season
 * show has no slider: the date alone makes the plan. The counts (aired,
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
  onPlan: (plan: MarkPlan | null) => void;
}) {
  const sectionId = useId();
  const dateId = useId();
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<{ seasons: SeasonCount[]; max: number } | null>(null);
  const [countsError, setCountsError] = useState(false);
  const [countsTry, setCountsTry] = useState(0);
  const [target, setTarget] = useState<number | null>(null);
  const [dateSet, setDateSet] = useState(false);
  const [date, setDate] = useState<Date>(thisMonth);
  const [precision, setPrecision] = useState<WatchPrecision>("month");
  const [dateOpen, setDateOpen] = useState(false);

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
  const covered = seasons && stop !== null ? seasons.slice(0, stop).filter((s) => s.unwatched > 0).length : 0;

  useEffect(() => {
    if (!open || stuck || stop === null || !dateSet || newEps === 0 || overLimit) {
      onPlan(null);
      return;
    }
    const w = toWatchWhen(date, precision);
    onPlan({
      season: labels[stop - 1],
      episodes: newEps,
      watchedAt: w.watchedAt,
      ...(w.watchedAtPrecision ? { watchedAtPrecision: w.watchedAtPrecision } : {}),
    });
    // labels is derived from seasons; its identity follows them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, stuck, stop, dateSet, newEps, overLimit, date, precision, seasons, onPlan]);

  const onPickPrecision = useCallback((p: PickPrecision) => {
    if (p !== "exact") setPrecision(p);
  }, []);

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
  const dateLine = dateSet && stop !== null && !overLimit && covered > 1 ? `All ${newEps} on this date` : null;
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
          {!allWatched && (
            <div className="mt-1 border-t border-white/[0.07]">
              <button
                type="button"
                onClick={() => {
                  // Opening the picker sets a date (the wheels' value).
                  if (!dateOpen && !dateSet) setDateSet(true);
                  setDateOpen((v) => !v);
                }}
                aria-expanded={dateOpen}
                aria-controls={dateId}
                className={rowClass}
                data-watch-date-row
              >
                <span className="text-gray-200">Watch date</span>
                <span className="flex min-w-0 items-center gap-1.5 text-gray-400">
                  <span className="truncate tabular-nums">{dateSet ? dateRowLabel({ date, precision }) : "Not set"}</span>
                  <ChevronDownIcon className={`h-4 w-4 shrink-0 transition-transform ${dateOpen ? "rotate-180" : ""}`} />
                </span>
              </button>
              {dateLine && (
                <p className="-mt-2 pb-2.5 text-xs text-gray-500" data-date-line>
                  {dateLine}
                </p>
              )}
              {dateOpen && (
                <div id={dateId} className="pb-1 pt-1">
                  <WheelDatePicker
                    value={date}
                    onChange={setDate}
                    precision={precision}
                    onPrecisionChange={onPickPrecision}
                    undated={!dateSet}
                    onUndatedChange={(u) => setDateSet(!u)}
                    precisions={PRECISIONS}
                    showReadout={false}
                  />
                  {dateSet && (
                    <div className="-mb-1 flex justify-center">
                      <button
                        type="button"
                        onClick={() => {
                          setDateSet(false);
                          setDateOpen(false);
                        }}
                        className="flex min-h-[44px] items-center justify-center px-3 text-sm text-gray-400 transition-colors hover:text-gray-200 active:text-gray-200"
                      >
                        No date
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
