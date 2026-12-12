"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WatchPrecision } from "@/lib/watchDate";
import {
  atTimeOf,
  clampPick,
  dayKey,
  enterTime,
  hourLabel,
  hourRowIndex,
  hourWindow,
  startOfDay,
  timeLabel,
} from "@/lib/wheelHour";

// The wheels are drawn like iOS's: rows sit on a cylinder of radius
// CYL_RADIUS seen side-on, so they crowd together, shrink and dim towards
// the top and bottom. Layout (and scroll-snapping) stays a flat list with
// one ITEM_H per row; only the paint is bent (see cylinderCss). The column
// is the cylinder's visible face (2 × radius) plus a few px each side, so
// the outermost slivers are never cut off by the column's edge: about 7
// readable rows.
// The centre row pitch: the one number to change for roomier or tighter
// wheels (main's flat wheels used 40). The cylinder scales with it.
const ITEM_H = 32;
const CYL_RADIUS = Math.round(ITEM_H * 2.625);
const COL_H = CYL_RADIUS * 2 + 12;
// Spacer above the first row and below the last, so each can be centred.
const PAD = (COL_H - ITEM_H) / 2;
// Far enough back for "I saw that as a kid"; the wheel opens on the value's
// year (today's by default), so the range costs nothing until it's wanted.
const START_YEAR = 1950;
const SETTLE_MS = 600;
// Quiet time after the last scroll event (with no finger down) before a
// column counts as at rest.
const IDLE_MS = 140;
// Days either side of the selected one in the hour wheel's strip; it
// re-centres when it comes to rest.
const HOUR_SPAN = 2;
const DAY_MS = 86_400_000;
// The columns share 86% of the row, centred: the first column's start and
// the last one's end are padded by this much of the row's width (a
// percentage padding resolves against the row), so the values sit a little
// closer together while the padding strips still scroll their column.
const EDGE_INSET = "7%";

/**
 * The cylinder, as a CSS scroll-driven animation: no script runs while a
 * wheel scrolls, so native momentum and snapping are untouched. Each row's
 * slot is a view timeline over its column, widened so it covers every row
 * the cylinder shows, and the row's button is animated along it. A row
 * whose centre lies d px (in layout) from the column's centre sits at angle
 * θ = d / R and is painted at R·sin θ, squashed to cos θ of its height and
 * faded with it; rows past ±90° vanish.
 * Without scroll-driven animations (`@supports` fails) the column is the
 * flat list, faded at the edges by a mask.
 */
function cylinderCss(): string {
  const R = CYL_RADIUS;
  // Rows up to ±90° (R·π/2 of layout from the centre) are drawn; the
  // timeline reaches that far past the column's own edges.
  const outset = (R * Math.PI) / 2 - COL_H / 2;
  // The timeline's length: the row's centre runs from +L/2 to −L/2 about
  // the column's centre.
  const L = COL_H + 2 * outset + ITEM_H;
  const steps = 24;
  const frames: string[] = [];
  for (let k = 0; k <= steps; k++) {
    const p = k / steps;
    const d = L * (0.5 - p);
    const theta = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, d / R));
    const c = Math.max(0, Math.cos(theta));
    const ty = R * Math.sin(theta) - d;
    const sx = 1 - 0.12 * (1 - c);
    frames.push(
      `${(p * 100).toFixed(3)}%{transform:translateY(${ty.toFixed(2)}px) scale(${sx.toFixed(3)},${c.toFixed(3)});opacity:${Math.pow(c, 1.4).toFixed(3)}}`,
    );
  }
  const fade =
    "linear-gradient(180deg,transparent 0%,#000 30%,#000 70%,transparent 100%)";
  return [
    `.wheel-col{-webkit-mask-image:${fade};mask-image:${fade}}`,
    "@supports (animation-timeline: view()){",
    ".wheel-col{-webkit-mask-image:none;mask-image:none}",
    `.wheel-row{view-timeline:--wheel-row block;view-timeline-inset:${(-outset).toFixed(2)}px}`,
    ".wheel-row>button{animation:wheel-cylinder linear both;animation-timeline:--wheel-row}",
    "}",
    `@keyframes wheel-cylinder{${frames.join("")}}`,
  ].join("\n");
}
const CYLINDER_CSS = cylinderCss();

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

interface WheelItem {
  key: string;
  label: string;
  // Accessible name when the label alone says too little.
  ariaLabel?: string;
}

function WheelColumn({
  items,
  selectedIndex,
  onSelect,
  onSettle,
  resetKey,
  ariaLabel,
  first = false,
  last = false,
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
  // The row's first / last column: inset from the row's edge.
  first?: boolean;
  last?: boolean;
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

  // A replaced item list (the day wheel re-centred on another month, the
  // hour wheel on another day): the same value sits at a new index, so move
  // there instantly. The row under the selection band shows the same label
  // before and after, so nothing visibly moves.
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
      // Equal shares of the row (after the edge insets), text centred: the
      // whole column, inset included, scrolls; its rows take taps.
      className="wheel-col relative min-w-0 flex-1 overflow-y-auto"
      style={{
        height: COL_H,
        paddingLeft: first ? EDGE_INSET : undefined,
        paddingRight: last ? EDGE_INSET : undefined,
        scrollSnapType: "y mandatory",
        // A drag on a wheel scrolls the wheel and nothing else: at either end
        // it stops there instead of chaining to the sheet or the page.
        overscrollBehavior: "contain",
        touchAction: "pan-y",
      }}
    >
      <div style={{ height: PAD }} aria-hidden="true" />
      {items.map((item, i) => {
        const selected = i === selectedIndex;
        return (
          // The row's flat slot: it snaps and carries the cylinder's
          // timeline; the button inside is what gets bent.
          <div
            key={item.key}
            role="none"
            className="wheel-row"
            style={{ height: ITEM_H, scrollSnapAlign: "center" }}
          >
            <button
              type="button"
              role="option"
              aria-selected={selected}
              aria-label={item.ariaLabel}
              onClick={() =>
                ref.current?.scrollTo({ top: i * ITEM_H, behavior: "smooth" })
              }
              className={`flex h-full w-full items-center justify-center whitespace-nowrap text-center tabular-nums transition-colors ${
                selected
                  ? "text-lg font-medium text-white"
                  : "text-base text-gray-500"
              }`}
            >
              {item.label}
            </button>
          </div>
        );
      })}
      <div style={{ height: PAD }} aria-hidden="true" />
    </div>
  );
}

/**
 * How precisely the date is known: "exact" (Time: a full instant, the hour
 * wheel set) or a coarse watchedAtPrecision (src/lib/watchDate.ts).
 */
export type PickPrecision = "exact" | WatchPrecision;

const PRECISIONS: { value: PickPrecision; label: string }[] = [
  { value: "exact", label: "Time" },
  { value: "day", label: "Day" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
];

// The year wheel's extra last row in Year precision: no date at all.
const UNKNOWN_LABEL = "Unknown";

/**
 * Month / day / year (/ hour) wheels for a past moment. The day wheel rolls
 * over continuously: it holds the days of the previous, current and next
 * month (never past today), so scrolling up from the 1st lands on the last
 * day of the month before and the month (and year) wheels follow. Once it
 * comes to rest it quietly re-centres on the selected month.
 *
 * At Time precision ("exact") a fourth wheel takes the hour
 * (src/lib/wheelHour.ts): a strip of consecutive days' hours, so scrolling
 * on past 11 PM moves to the next day (and back past 12 AM to the day
 * before) and the other wheels follow; it re-centres on the selected day
 * when at rest. A moved hour wheel sets the value to that hour (minutes 0);
 * a value with minutes (an existing log) keeps them until it moves.
 * Switching to Time restores the last time chosen in this picker, else the
 * current hour of day. Nothing after now is offered.
 *
 * With `precision`, a row of plain text choices (Time · Day · Month · Year,
 * or the subset in `precisions`) sits above the readout and the wheels that
 * don't apply are hidden: Day shows month + day + year, Month month + year,
 * Year only the year. In Year the year wheel ends with one more row,
 * "Unknown" (one step below this year, where the wheel opens), meaning no
 * date at all (`undated`). The wheels keep their height in every precision,
 * so the sheet never jumps. The value itself is never rounded here: the
 * caller writes the period's start (watchDate.toWatchWhen).
 */
export default function WheelDatePicker({
  value,
  onChange,
  precision,
  onPrecisionChange,
  undated = false,
  onUndatedChange,
  precisions,
  showReadout = true,
}: {
  value: Date;
  onChange: (next: Date) => void;
  // Absent: no precision row (always Time).
  precision?: PickPrecision;
  onPrecisionChange?: (next: PickPrecision) => void;
  // Year precision only: the wheel sits on "Unknown".
  undated?: boolean;
  onUndatedChange?: (next: boolean) => void;
  // The choices offered in the precision row (in PRECISIONS order); absent:
  // all four.
  precisions?: readonly PickPrecision[];
  // The spelled-out date line above the wheels. Off when the caller shows
  // the value itself (the log sheet's Date row); it is still read out to
  // screen readers as the wheels move.
  showReadout?: boolean;
}) {
  const mode: PickPrecision = precision ?? "exact";
  const timed = mode === "exact";
  const isUndated = mode === "year" && undated;
  const year = value.getFullYear();
  const month = value.getMonth();
  const valueMonth = monthKey(value);

  const now = new Date();
  const today = startOfDay(now);
  const currentYear = today.getFullYear();
  const years: number[] = [];
  for (let y = START_YEAR; y <= currentYear; y++) years.push(y);
  const earliest = new Date(START_YEAR, 0, 1);

  // The month the day wheel's window is centred on. It follows the value
  // right away when the month or year wheel (or anything outside the
  // picker) moves it, but only once the day wheel comes to rest when the
  // day wheel itself crosses a month edge.
  const [anchor, setAnchor] = useState(valueMonth);
  const effectiveAnchor =
    Math.abs(valueMonth - anchor) > 1 ? valueMonth : anchor;
  if (effectiveAnchor !== anchor) setAnchor(effectiveAnchor);

  // The day the hour wheel's strip is centred on, likewise: it follows the
  // value at once, unless the hour wheel itself is what moved it (then once
  // that wheel comes to rest, or when the value nears the strip's end).
  const valueDay = startOfDay(value).getTime();
  const [hourAnchor, setHourAnchor] = useState(valueDay);
  const [hourMoving, setHourMoving] = useState(false);
  const hourFar = Math.abs(valueDay - hourAnchor) > (HOUR_SPAN - 0.5) * DAY_MS;
  const effectiveHourAnchor = !hourMoving || hourFar ? valueDay : hourAnchor;
  if (effectiveHourAnchor !== hourAnchor) setHourAnchor(effectiveHourAnchor);

  // The last time of day chosen at Time, restored when Time is picked
  // again; null until there is one (Time then starts on the current hour).
  const [lastTime, setLastTime] = useState<Date | null>(() =>
    timed ? value : null,
  );

  // A timed value set from outside (the air-date shortcut keeps the chosen
  // time) never lands in the future either.
  const valueMs = value.getTime();
  useEffect(() => {
    if (!timed) return;
    const clamped = clampPick(new Date(valueMs), true, new Date());
    if (clamped.getTime() !== valueMs) onChange(clamped);
  }, [timed, valueMs, onChange]);

  const anchorYear = Math.floor(effectiveAnchor / 12);
  const anchorMonth = effectiveAnchor % 12;
  const windowStart = new Date(anchorYear, anchorMonth - 1, 1);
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
  const valueDayKey = dayKey(value);
  const dayIndex = Math.max(
    0,
    dayDates.findIndex((d) => dayKey(d) === valueDayKey),
  );

  const readout = isUndated
    ? "Date unknown"
    : mode === "year"
      ? String(year)
      : new Intl.DateTimeFormat("en-US", {
          ...(mode === "month" ? {} : { weekday: "long", day: "numeric" }),
          month: "long",
          year: "numeric",
        }).format(value) + (timed ? ` · ${timeLabel(value)}` : "");

  // Moves the value (never past now), returning where it landed.
  function commit(next: Date): Date {
    const clamped = clampPick(next, timed, new Date());
    if (clamped.getTime() !== value.getTime()) onChange(clamped);
    return clamped;
  }

  function commitMonthYear(nextYear: number, nextMonth: number) {
    const day = Math.min(value.getDate(), daysInMonth(nextYear, nextMonth));
    const next = commit(atTimeOf(new Date(nextYear, nextMonth, day), value));
    setAnchor(monthKey(next));
  }

  function choosePrecision(next: PickPrecision) {
    if (next === mode) return;
    if (next !== "year" && undated) onUndatedChange?.(false);
    // Leaving Time keeps its time for coming back; entering it restores
    // that (or starts on the current hour).
    if (timed) setLastTime(value);
    if (next === "exact") {
      const at = enterTime(value, lastTime, new Date());
      if (at.getTime() !== value.getTime()) onChange(at);
    }
    onPrecisionChange?.(next);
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

  const showDay = mode === "exact" || mode === "day";
  const showMonth = mode !== "year";

  const hourRows = timed
    ? hourWindow(new Date(effectiveHourAnchor), now, HOUR_SPAN, earliest)
    : [];
  const shortDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
  const hourItems: WheelItem[] = hourRows.map((row) => ({
    key: `h${row.at.getTime()}`,
    label: hourLabel(row.at),
    ariaLabel: `${hourLabel(row.at)}, ${shortDay.format(row.day)}`,
  }));
  const hourIndex = Math.max(0, hourRowIndex(hourRows, value));

  function onHourSelect(i: number) {
    const row = hourRows[i];
    if (!row) return;
    setHourMoving(true);
    const next = clampPick(row.at, true, new Date());
    if (next.getTime() !== value.getTime()) onChange(next);
  }

  const choices = precisions
    ? PRECISIONS.filter((p) => precisions.includes(p.value))
    : PRECISIONS;

  // Remount a wheel only when its list changes shape (Year's extra
  // "Unknown" row), not when Time adds the hour wheel beside it.
  const colKey = timed ? "day" : mode;

  return (
    <div>
      <style href="wheel-date-picker" precedence="default">
        {CYLINDER_CSS}
      </style>
      {precision !== undefined && (
        <div
          role="radiogroup"
          aria-label="How well do you know the date?"
          className="-mt-1 mb-1 grid"
          style={{ gridTemplateColumns: `repeat(${choices.length}, minmax(0, 1fr))` }}
        >
          {choices.map((p) => {
            const on = p.value === mode;
            return (
              <button
                key={p.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => choosePrecision(p.value)}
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
        className={
          showReadout
            ? `mb-2 text-center text-sm font-medium ${isUndated ? "text-gray-500" : "text-gray-200"}`
            : "sr-only"
        }
        aria-live="polite"
      >
        {readout}
      </p>
      <div className="relative mb-2">
        <div
          className="pointer-events-none absolute inset-x-0 z-10 rounded-xl bg-white/[0.07]"
          style={{ top: PAD, height: ITEM_H }}
          aria-hidden="true"
        />
        <div className="flex">
          {showMonth && (
            <WheelColumn
              key={`month-${colKey}`}
              items={monthItems}
              selectedIndex={month}
              onSelect={(i) => commitMonthYear(year, i)}
              ariaLabel="Month"
              first
            />
          )}
          {showDay && (
            <WheelColumn
              key={`day-${colKey}`}
              items={dayItems}
              selectedIndex={dayIndex}
              resetKey={String(effectiveAnchor)}
              onSelect={(i) => {
                const d = dayDates[i];
                if (d) commit(atTimeOf(d, value));
              }}
              onSettle={() => {
                if (valueMonth !== effectiveAnchor) setAnchor(valueMonth);
              }}
              ariaLabel="Day"
            />
          )}
          <WheelColumn
            // Remount per precision: Year's list has the extra "Unknown" row.
            key={`year-${colKey}`}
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
            first={mode === "year"}
            last={!timed}
          />
          {timed && (
            <WheelColumn
              key="hour"
              items={hourItems}
              selectedIndex={hourIndex}
              resetKey={String(effectiveHourAnchor)}
              onSelect={onHourSelect}
              onSettle={() => setHourMoving(false)}
              ariaLabel="Hour"
              last
            />
          )}
        </div>
      </div>
    </div>
  );
}
