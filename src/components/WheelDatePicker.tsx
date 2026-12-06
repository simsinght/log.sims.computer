"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WatchPrecision } from "@/lib/watchDate";

const ITEM_H = 40;
const VISIBLE_ROWS = 5;
const PAD = ITEM_H * 2;
// Far enough back for "I saw that as a kid"; the wheel opens on the value's
// year (today's by default), so the range costs nothing until it's wanted.
const START_YEAR = 1950;
const SETTLE_MS = 600;
// Quiet time after the last scroll event (with no finger down) before a
// column counts as at rest.
const IDLE_MS = 140;

const MONTH_ABBR = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

// Months since year 0: one number per calendar month, so neighbours differ
// by one across a year boundary.
function monthKey(date: Date): number {
  return date.getFullYear() * 12 + date.getMonth();
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

// `day` (a calendar date) at `timeOf`'s time of day.
function atTimeOf(day: Date, timeOf: Date): Date {
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate(),
    timeOf.getHours(),
    timeOf.getMinutes(),
    timeOf.getSeconds(),
    0,
  );
}

function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

// A calendar date never later than today (the time of day is kept).
function clampToToday(date: Date): Date {
  const today = startOfToday();
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return day > today ? atTimeOf(today, date) : date;
}

interface WheelItem {
  key: string;
  label: string;
}

function WheelColumn({
  items,
  selectedIndex,
  onSelect,
  onSettle,
  resetKey,
  ariaLabel,
  align,
}: {
  items: WheelItem[];
  selectedIndex: number;
  onSelect: (index: number) => void;
  // Called once the column has come to rest after it scrolled.
  onSettle?: () => void;
  // When this changes the item list has been replaced: jump (no animation)
  // straight to selectedIndex instead of scrolling to it.
  resetKey?: string;
  ariaLabel: string;
  align: "start" | "center" | "end";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const committed = useRef(selectedIndex);
  const rafId = useRef<number | null>(null);
  // Index a programmatic smooth scroll is animating towards; the rows it passes
  // through on the way must not be read back as user selections.
  const settlingOn = useRef<number | null>(null);
  const touching = useRef(false);
  const idleTimer = useRef<number | undefined>(undefined);
  const lastResetKey = useRef(resetKey);
  const latest = useRef({ onSettle, selectedIndex });
  useEffect(() => {
    latest.current = { onSettle, selectedIndex };
  });

  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollTop = selectedIndex * ITEM_H;
    committed.current = selectedIndex;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A replaced item list (the day wheel re-centred on another month): the
  // same date sits at a new index, so move there instantly. The row under
  // the selection band shows the same label before and after, so nothing
  // visibly moves.
  useLayoutEffect(() => {
    if (resetKey === lastResetKey.current) return;
    lastResetKey.current = resetKey;
    settlingOn.current = null;
    committed.current = selectedIndex;
    if (ref.current) ref.current.scrollTop = selectedIndex * ITEM_H;
  }, [resetKey, selectedIndex]);

  useEffect(() => {
    if (selectedIndex === committed.current || !ref.current) return;
    committed.current = selectedIndex;
    settlingOn.current = selectedIndex;
    ref.current.scrollTo({ top: selectedIndex * ITEM_H, behavior: "smooth" });
    const timer = window.setTimeout(() => {
      settlingOn.current = null;
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [selectedIndex]);

  useEffect(() => () => window.clearTimeout(idleTimer.current), []);

  function scheduleSettle() {
    window.clearTimeout(idleTimer.current);
    idleTimer.current = window.setTimeout(() => {
      if (touching.current) return;
      const el = ref.current;
      const { onSettle: settle, selectedIndex: wanted } = latest.current;
      // A row the picker refused (a month after today) springs back.
      if (el && settlingOn.current === null && committed.current !== wanted) {
        committed.current = wanted;
        settlingOn.current = wanted;
        el.scrollTo({ top: wanted * ITEM_H, behavior: "smooth" });
        window.setTimeout(() => {
          settlingOn.current = null;
        }, SETTLE_MS);
      }
      settle?.();
    }, IDLE_MS);
  }

  function handleScroll() {
    scheduleSettle();
    if (rafId.current != null) return;
    rafId.current = requestAnimationFrame(() => {
      rafId.current = null;
      const el = ref.current;
      if (!el) return;
      if (settlingOn.current !== null) {
        if (Math.abs(el.scrollTop - settlingOn.current * ITEM_H) < 1) {
          settlingOn.current = null;
        }
        return;
      }
      const idx = Math.max(
        0,
        Math.min(items.length - 1, Math.round(el.scrollTop / ITEM_H)),
      );
      if (idx !== committed.current) {
        committed.current = idx;
        onSelect(idx);
      }
    });
  }

  function endTouch() {
    touching.current = false;
    scheduleSettle();
  }

  const textAlign =
    align === "start"
      ? "text-left pl-3"
      : align === "end"
        ? "text-right pr-3"
        : "text-center";

  return (
    <div
      ref={ref}
      onScroll={handleScroll}
      onTouchStart={() => {
        touching.current = true;
        window.clearTimeout(idleTimer.current);
      }}
      onTouchEnd={endTouch}
      onTouchCancel={endTouch}
      role="listbox"
      aria-label={ariaLabel}
      className="wheel-col relative flex-1 overflow-y-auto"
      style={{
        height: ITEM_H * VISIBLE_ROWS,
        scrollSnapType: "y mandatory",
        // A drag on a wheel scrolls the wheel and nothing else: at either end
        // it stops there instead of chaining to the sheet or the page.
        overscrollBehavior: "contain",
        touchAction: "pan-y",
        WebkitMaskImage:
          "linear-gradient(180deg, transparent 0%, #000 34%, #000 66%, transparent 100%)",
        maskImage:
          "linear-gradient(180deg, transparent 0%, #000 34%, #000 66%, transparent 100%)",
      }}
    >
      <div style={{ height: PAD }} aria-hidden="true" />
      {items.map((item, i) => {
        const selected = i === selectedIndex;
        return (
          <button
            key={item.key}
            type="button"
            role="option"
            aria-selected={selected}
            onClick={() =>
              ref.current?.scrollTo({ top: i * ITEM_H, behavior: "smooth" })
            }
            className={`flex w-full items-center justify-center ${textAlign} tabular-nums transition-colors ${
              selected
                ? "text-lg font-medium text-white"
                : "text-base text-gray-500"
            }`}
            style={{ height: ITEM_H, scrollSnapAlign: "center" }}
          >
            {item.label}
          </button>
        );
      })}
      <div style={{ height: PAD }} aria-hidden="true" />
    </div>
  );
}

/**
 * How precisely the date is known: "exact" (the full value, as before) or a
 * coarse watchedAtPrecision (src/lib/watchDate.ts).
 */
export type PickPrecision = "exact" | WatchPrecision;

const PRECISIONS: { value: PickPrecision; label: string }[] = [
  { value: "exact", label: "Exact" },
  { value: "day", label: "Day" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
];

// The year wheel's extra last row in Year precision: no date at all.
const UNKNOWN_LABEL = "Unknown";

/**
 * Month / day / year wheels for a past date. The day wheel rolls over
 * continuously: it holds the days of the previous, current and next month
 * (never past today), so scrolling up from the 1st lands on the last day of
 * the month before and the month (and year) wheels follow. Once it comes to
 * rest it quietly re-centres on the selected month. Dates after today are
 * never offered; the value's time of day is kept as it is.
 *
 * With `precision`, a row of plain text choices (Exact · Day · Month · Year,
 * or the subset in `precisions`) sits above the readout and the wheels that no longer apply are hidden:
 * Month shows month + year, Year only the year. In Year the year wheel ends
 * with one more row, "Unknown" (one step below this year, where the wheel
 * opens), meaning no date at all (`undated`). The wheels keep their height in
 * every precision, so the sheet never jumps. The value itself is never
 * rounded here: the caller writes the period's start (watchDate.toWatchWhen),
 * so stepping back to Exact restores the day and time.
 */
export default function WheelDatePicker({
  value,
  onChange,
  showTime = false,
  precision,
  onPrecisionChange,
  undated = false,
  onUndatedChange,
  precisions,
}: {
  value: Date;
  onChange: (next: Date) => void;
  // Add the value's time of day to the readout (editing an existing watch).
  showTime?: boolean;
  // Absent: no precision row (always exact).
  precision?: PickPrecision;
  onPrecisionChange?: (next: PickPrecision) => void;
  // Year precision only: the wheel sits on "Unknown".
  undated?: boolean;
  onUndatedChange?: (next: boolean) => void;
  // The choices offered in the precision row (in PRECISIONS order); absent:
  // all four. The log sheet leaves out Exact: it has no time control, so an
  // "exact" Earlier date would carry a made-up time of day.
  precisions?: readonly PickPrecision[];
}) {
  const mode: PickPrecision = precision ?? "exact";
  const isUndated = mode === "year" && undated;
  const year = value.getFullYear();
  const month = value.getMonth();
  const valueMonth = monthKey(value);

  const today = startOfToday();
  const currentYear = today.getFullYear();
  const years: number[] = [];
  for (let y = START_YEAR; y <= currentYear; y++) years.push(y);

  // The month the day wheel's window is centred on. It follows the value
  // right away when the month or year wheel (or anything outside the
  // picker) moves it, but only once the day wheel comes to rest when the
  // day wheel itself crosses a month edge.
  const [anchor, setAnchor] = useState(valueMonth);
  const effectiveAnchor =
    Math.abs(valueMonth - anchor) > 1 ? valueMonth : anchor;
  if (effectiveAnchor !== anchor) setAnchor(effectiveAnchor);

  const anchorYear = Math.floor(effectiveAnchor / 12);
  const anchorMonth = effectiveAnchor % 12;
  const windowStart = new Date(anchorYear, anchorMonth - 1, 1);
  const earliest = new Date(START_YEAR, 0, 1);
  const first = windowStart < earliest ? earliest : windowStart;
  const windowEnd = new Date(anchorYear, anchorMonth + 2, 0);
  const last = windowEnd > today ? today : windowEnd;
  const dayDates: Date[] = [];
  for (
    let d = new Date(first);
    d <= last;
    d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)
  ) {
    dayDates.push(d);
  }
  const valueDay = dayKey(value);
  const dayIndex = Math.max(
    0,
    dayDates.findIndex((d) => dayKey(d) === valueDay),
  );

  const readout = isUndated
    ? "Date unknown"
    : mode === "year"
      ? String(year)
      : new Intl.DateTimeFormat("en-US", {
          ...(mode === "month" ? {} : { weekday: "long", day: "numeric" }),
          month: "long",
          year: "numeric",
          ...(showTime && mode === "exact" ? { hour: "numeric", minute: "2-digit" } : {}),
        }).format(value);

  function commitMonthYear(nextYear: number, nextMonth: number) {
    const day = Math.min(value.getDate(), daysInMonth(nextYear, nextMonth));
    const next = clampToToday(
      atTimeOf(new Date(nextYear, nextMonth, day), value),
    );
    setAnchor(monthKey(next));
    if (next.getTime() !== value.getTime()) onChange(next);
  }

  const monthItems: WheelItem[] = MONTH_ABBR.map((label, i) => ({
    key: `m${i}`,
    label,
  }));
  const dayItems: WheelItem[] = dayDates.map((d) => ({
    key: dayKey(d),
    label: String(d.getDate()),
  }));
  const yearItems: WheelItem[] = years.map((y) => ({
    key: `y${y}`,
    label: String(y),
  }));
  if (mode === "year") yearItems.push({ key: "unknown", label: UNKNOWN_LABEL });
  const yearIndex = isUndated ? years.length : year - START_YEAR;

  const choices = precisions
    ? PRECISIONS.filter((p) => precisions.includes(p.value))
    : PRECISIONS;

  const showDay = mode === "exact" || mode === "day";
  const showMonth = mode !== "year";

  return (
    <div>
      {precision !== undefined && (
        <div
          role="radiogroup"
          aria-label="How well do you know the date?"
          className={`-mt-1 mb-1 grid ${choices.length === 3 ? "grid-cols-3" : "grid-cols-4"}`}
        >
          {choices.map((p) => {
            const on = p.value === mode;
            return (
              <button
                key={p.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  if (on) return;
                  if (p.value !== "year" && undated) onUndatedChange?.(false);
                  onPrecisionChange?.(p.value);
                }}
                className={`flex h-10 items-center justify-center text-sm transition-colors ${
                  on
                    ? "font-medium text-white underline decoration-white/40 underline-offset-[6px]"
                    : "text-gray-500 hover:text-gray-300"
                }`}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      )}
      <p
        className={`mb-1 text-center text-sm font-medium ${
          isUndated ? "text-gray-500" : "text-gray-200"
        }`}
        aria-live="polite"
      >
        {readout}
      </p>
      <div className="relative">
        <div
          className="pointer-events-none absolute inset-x-0 z-10 rounded-xl bg-white/[0.07]"
          style={{ top: PAD, height: ITEM_H }}
          aria-hidden="true"
        />
        <div className="flex">
          {showMonth && (
            <WheelColumn
              key={`month-${mode}`}
              items={monthItems}
              selectedIndex={month}
              onSelect={(i) => commitMonthYear(year, i)}
              ariaLabel="Month"
              align="start"
            />
          )}
          {showDay && (
            <WheelColumn
              key={`day-${mode}`}
              items={dayItems}
              selectedIndex={dayIndex}
              resetKey={String(effectiveAnchor)}
              onSelect={(i) => {
                const d = dayDates[i];
                if (d) onChange(atTimeOf(d, value));
              }}
              onSettle={() => {
                if (valueMonth !== effectiveAnchor) setAnchor(valueMonth);
              }}
              ariaLabel="Day"
              align="center"
            />
          )}
          <WheelColumn
            // Remount per precision: Year's list has the extra "Unknown" row.
            key={`year-${mode}`}
            items={yearItems}
            selectedIndex={yearIndex}
            onSelect={(i) => {
              if (i >= years.length) {
                onUndatedChange?.(true);
                return;
              }
              if (undated) onUndatedChange?.(false);
              commitMonthYear(START_YEAR + i, month);
            }}
            ariaLabel="Year"
            align={mode === "year" ? "center" : "end"}
          />
        </div>
      </div>
    </div>
  );
}
