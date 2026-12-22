"use client";

import { useEffect, useId, useState } from "react";
import SeasonSlider from "@/components/ui/SeasonSlider";
import { ChevronDownIcon } from "@/components/ui/icons/ChevronDownIcon";
import { apiFetch, readJson } from "@/lib/client/apiFetch";
import type { WatchPrecision } from "@/lib/watchDate";
import { clampStop, markingValueLabel, sliderFloor, toMark, watchedThrough, type SeasonCount } from "@/lib/showLog";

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
 * one row, "Mark seasons watched", closed when the sheet opens. Opened, it
 * shows the season slider (src/components/ui/SeasonSlider.tsx) with the
 * seasons already watched filled and nothing chosen, and the count line.
 * The date is the sheet's one Watch date row (`when`, null when not set).
 * Only a chosen season and a date make a plan (onPlan): a date alone, even
 * one prefilled from a stored finished date, marks nothing; left alone,
 * there is no plan and Save marks nothing. Like the date row, the row keeps
 * its value when closed: "Up to Season N" ("All seasons" on the last) on the right and the count line
 * under it (only the slider hides), and Save marks it. The choice is cleared
 * on the slider (SeasonSlider: back onto the watched part, a tap on the
 * lens, Backspace). A one-season show has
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
  onChosenAirDate,
  onChosenCount,
  clearKey = 0,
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
  // The chosen season's last aired episode's date (the picker's Air date).
  onChosenAirDate?: (airDate: string | null) => void;
  // The chosen season's new episodes, null when none is chosen (the sheet's
  // "No watch date" prompt).
  onChosenCount?: (episodes: number | null) => void;
  // A change clears the choice (the prompt's "Save rating only").
  clearKey?: number;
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
    if (stuck || stop === null || !when || newEps === 0 || overLimit || !seasons) {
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
  }, [stuck, stop, when, newEps, overLimit, seasons, onPlan]);

  useEffect(() => {
    if (clearKey > 0) setTarget(null);
  }, [clearKey]);
  useEffect(() => {
    onChosenCount?.(stop !== null && !single && !overLimit ? newEps : null);
  }, [stop, single, overLimit, newEps, onChosenCount]);

  const chosenAir = seasons && stop !== null ? (seasons[stop - 1]?.lastAired ?? null) : null;
  useEffect(() => {
    onChosenAirDate?.(chosenAir);
  }, [chosenAir, onChosenAirDate]);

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
        <span className="text-gray-200">Mark seasons watched</span>
        <span className="flex min-w-0 items-center gap-1.5 text-gray-400">
          {stop !== null && !single && (
            <span className="truncate tabular-nums" data-show-marking-value>
              {markingValueLabel(stop, labels)}
            </span>
          )}
          <ChevronDownIcon className={`h-4 w-4 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {/* Closed with a season chosen: its count line stays, as the date row's. */}
      {!open && stop !== null && line && (
        <p className="-mt-2 pb-2.5 text-xs tabular-nums text-gray-500" data-mark-line>
          {line}
        </p>
      )}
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
          {/* Its height held with or without text (padding included), so the
              sheet never grows and the slider never moves. */}
          <p className={`text-xs tabular-nums text-gray-500 ${single ? "pb-1" : "min-h-[1.5rem] pt-2"}`} data-mark-line>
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
