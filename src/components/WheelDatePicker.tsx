"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

const ITEM_H = 40;
const VISIBLE_ROWS = 5;
const PAD = ITEM_H * 2;
const START_YEAR = 2000;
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
 * Month / day / year wheels for a past date. The day wheel rolls over
 * continuously: it holds the days of the previous, current and next month
 * (never past today), so scrolling up from the 1st lands on the last day of
 * the month before and the month (and year) wheels follow. Once it comes to
 * rest it quietly re-centres on the selected month. Dates after today are
 * never offered; the value's time of day is kept as it is.
 */
export default function WheelDatePicker({
  value,
  onChange,
  showTime = false,
}: {
  value: Date;
  onChange: (next: Date) => void;
  // Add the value's time of day to the readout (editing an existing watch).
  showTime?: boolean;
}) {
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

  const readout = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    ...(showTime ? { hour: "numeric", minute: "2-digit" } : {}),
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

  return (
    <div>
      <p className="mb-1 text-center text-sm font-medium text-gray-200">
        {readout}
      </p>
      <div className="relative">
        <div
          className="pointer-events-none absolute inset-x-0 z-10 rounded-xl bg-white/[0.07]"
          style={{ top: PAD, height: ITEM_H }}
          aria-hidden="true"
        />
        <div className="flex">
          <WheelColumn
            items={monthItems}
            selectedIndex={month}
            onSelect={(i) => commitMonthYear(year, i)}
            ariaLabel="Month"
            align="start"
          />
          <WheelColumn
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
          <WheelColumn
            items={yearItems}
            selectedIndex={year - START_YEAR}
            onSelect={(i) => commitMonthYear(START_YEAR + i, month)}
            ariaLabel="Year"
            align="end"
          />
        </div>
      </div>
    </div>
  );
}
